/** Experimental (`--gpu-keep-awake`), off unless the operator asks for it. While this computer waits between two steps of
 * a split model's answer, a 4-byte write and an empty submission every `intervalMs` keep its GPU from going idle. None is
 * sent while the GPU has not finished the one before.
 * It never runs during a step, and stops when the answer ends, fails, is cancelled or has had no step for `quietMs`.
 * It uses the device Reploid already owns and one private buffer; results, permissions and routing do not depend on it.
 * One owner serves every stage in the process. A failure turns it off and is reported once; no step sees it. */
const STEPS = ['executeStage', 'executeGroup0', 'executeGroup1', 'executeCanonicalGroup0', 'executeCanonicalGroup1'];

export const KEEP_AWAKE_MS = Object.freeze({ least: 10, most: 1000, usual: 50 });

export function createGpuKeepAwake({ intervalMs = KEEP_AWAKE_MS.usual, quietMs = 3000, now = () => performance.now(), onEvent = () => {} } = {}) {
  const sessions = new Set(), value = new Uint32Array(1);
  let device = null, buffer = null, timer = null, running = 0, disabled = false, pending = false, ticks = 0, waits = 0;
  const report = event => { try { onEvent({ event: 'gpu-keep-awake', ...event }); } catch { /* A status line never fails a step. */ } };
  const stop = () => { if (timer !== null) { clearInterval(timer); timer = null; } };
  const release = () => {
    stop();
    const owned = buffer; buffer = null; device = null; pending = false;
    try { owned?.destroy(); } catch { /* The device's own teardown frees it. */ }
  };
  const disable = error => {
    if (disabled) return;
    disabled = true; release(); report({ state: 'disabled', reason: String(error?.message || error).slice(0, 200), ticks });
  };
  const send = () => {
    value[0] = (value[0] + 1) >>> 0;
    device.queue.writeBuffer(buffer, 0, value);
    device.queue.submit([device.createCommandEncoder().finish()]);
    const owned = buffer;
    pending = true;
    // Once the buffer is released, a late answer changes nothing.
    device.queue.onSubmittedWorkDone().then(() => { if (buffer === owned) pending = false; }, error => { if (buffer === owned) disable(error); });
  };
  const waiting = () => {
    const time = now();
    let found = false;
    for (const { attempts } of sessions) for (const [id, steppedAt] of attempts) {
      if (time - steppedAt >= quietMs) attempts.delete(id); else found = true;
    }
    return found;
  };
  const tick = () => {
    if (!waiting()) { stop(); return; }
    if (pending) return;
    try { send(); ticks++; } catch (error) { disable(error); }
  };
  const update = () => {
    if (!buffer || running > 0 || !waiting()) { stop(); return; }
    if (timer === null) { timer = setInterval(tick, intervalMs); timer.unref?.(); waits++; }
  };
  const acquire = async getDevice => {
    try {
      const found = await getDevice();
      if (buffer || disabled || sessions.size === 0) return;
      if (!found) throw new Error('No GPU device is open');
      // The first write and submission are checked here, before any step, because later ones report errors asynchronously.
      found.pushErrorScope('validation');
      try {
        device = found;
        buffer = found.createBuffer({ label: 'reploid-keep-awake', size: 16, usage: globalThis.GPUBufferUsage.COPY_DST });
        send();
      } finally {
        const invalid = await found.popErrorScope();
        if (invalid) disable(invalid);
      }
      if (buffer === null) return; // Disabled above, or every session closed meanwhile.
      Promise.resolve(found.lost).then(() => { if (buffer && device === found) disable('The GPU device was lost'); }, () => {});
      report({ state: 'ready', intervalMs, quietMs });
    } catch (error) { disable(error); }
  };
  const wrapSession = session => {
    const record = { attempts: new Map(), calls: new Set(), closed: false };
    sessions.add(record);
    const step = async (method, request) => {
      const call = { id: request.identity?.attemptId, ended: false };
      let open = false;
      record.calls.add(call); running++; stop();
      try {
        const result = await session[method](request);
        open = result?.done !== true;
        return result;
      } finally {
        record.calls.delete(call); running--;
        // An answer that was closed while its last step still ran stays closed.
        if (open && !call.ended && !record.closed) record.attempts.set(call.id, now()); else record.attempts.delete(call.id);
        update();
      }
    };
    return Object.freeze({ ...session,
      ...Object.fromEntries(STEPS.filter(method => typeof session[method] === 'function').map(method => [method, request => step(method, request)])),
      closeAttempt(request) {
        const id = request.identity?.attemptId;
        for (const call of record.calls) if (call.id === id) call.ended = true;
        record.attempts.delete(id); update();
        return session.closeAttempt(request);
      },
      close() {
        // The buffer goes before the session, and so before the GPU host retires the device.
        if (!record.closed) {
          record.closed = true; record.attempts.clear(); sessions.delete(record);
          if (sessions.size > 0) update();
          else if (buffer) { release(); report({ state: 'stopped', ticks, waits }); }
        }
        return session.close();
      } });
  };
  return Object.freeze({
    /** Wraps a Doppler resident partition factory. `getDevice` resolves the device its sessions run on. */
    wrapFactory: (factory, getDevice) => ({ ...factory, async openResidentPartition(options) {
      const session = wrapSession(await factory.openResidentPartition(options));
      await acquire(getDevice);
      return session;
    } })
  });
}
