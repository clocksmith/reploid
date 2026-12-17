/**
 * A serving computer's presence on its ledger, for a native host or a browser. A self-serve ledger lists another
 * account's computer only while it reports capacity (`observe`, sent by hosts that follow placement) or presence; a
 * computer that follows no placement would otherwise never be sent another account's request.
 * Reports at a third of the period the ledger says a report lasts. A ledger that predates presence is told once and
 * left alone; any other failure is retried on the same schedule. `onRefusal` is told when the ledger refuses a report
 * (a removed key, a clock outside the allowance), so the caller can stop serving; the schedule itself is unchanged.
 */
export function startFleetPresence({ credits, computerId, participantId, onWarning = () => {}, onRefusal = () => {}, fallbackMs = 10000 }) {
  let timer = null, stopped = false;
  const report = async () => {
    timer = null;
    let next = fallbackMs;
    try {
      const reply = await credits.call('present', { id: computerId, participantId, observedAt: Date.now() });
      if (Number.isSafeInteger(reply?.expiresInMs) && reply.expiresInMs > 0) next = Math.max(1000, Math.floor(reply.expiresInMs / 3));
    } catch (error) {
      if (/Unknown fleet operation/.test(error.message)) {
        onWarning('This ledger takes no presence reports: a self-serve ledger lists this computer to other accounts only while it follows placement.');
        return;
      }
      if (error.code === 'FLEET_REJECTED') onRefusal(error);
    }
    if (!stopped) { timer = setTimeout(report, next); timer.unref?.(); }
  };
  const first = report();
  return { first, stop() { stopped = true; clearTimeout(timer); timer = null; } };
}
