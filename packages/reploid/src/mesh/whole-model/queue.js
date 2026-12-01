/**
 * A provider's admitted requests: the ones running and the ones waiting for a slot. No transport and no model; the host
 * says when it is ready and hears when the queue changes.
 *
 * Waiting requests take turns: between the requesters that asked, and between one requester's lanes (its conversations),
 * first come first served within a lane. A waiting request ends when it is cancelled or waits longer than `timeoutMs`.
 */

/** How often a provider that is not ready looks again at the requests queued beside a free slot. */
const STALLED_QUEUE_POLL_MS = 1000;

/**
 * `ready()` gates starting a waiting request. `onChange()` runs when a request joins the queue or leaves it unrun, and
 * when a look for readiness started some; `onCancelled(entry, reason)` when a waiting request whose requester should
 * hear of it ends unrun. `entry` is what `enqueue` was given.
 */
export function createInboundQueue({ maxRunning, maxQueued, timeoutMs, ready, onChange, onCancelled }) {
  const running = new Map(), waiting = new Map();
  const consumerOrder = [], consumerBuckets = new Map();
  let stopped = false, stalledTimer = null;

  const removeFromBucket = entry => {
    const bucket = consumerBuckets.get(entry.consumer);
    if (!bucket) return;
    const queue = bucket.lanes.get(entry.lane);
    if (queue) {
      const index = queue.indexOf(entry);
      if (index >= 0) queue.splice(index, 1);
      if (!queue.length) {
        bucket.lanes.delete(entry.lane);
        const laneIndex = bucket.laneOrder.indexOf(entry.lane);
        if (laneIndex >= 0) bucket.laneOrder.splice(laneIndex, 1);
      }
    }
    if (!bucket.laneOrder.length) {
      consumerBuckets.delete(entry.consumer);
      const consumerIndex = consumerOrder.indexOf(entry.consumer);
      if (consumerIndex >= 0) consumerOrder.splice(consumerIndex, 1);
    }
  };

  const addToBucket = entry => {
    let bucket = consumerBuckets.get(entry.consumer);
    if (!bucket) {
      bucket = { laneOrder: [], lanes: new Map() };
      consumerBuckets.set(entry.consumer, bucket);
      consumerOrder.push(entry.consumer);
    }
    let queue = bucket.lanes.get(entry.lane);
    if (!queue) {
      queue = [];
      bucket.lanes.set(entry.lane, queue);
      bucket.laneOrder.push(entry.lane);
    }
    queue.push(entry);
  };

  const cancel = (key, reason, { notify = true } = {}) => {
    const entry = waiting.get(key);
    if (!entry) return false;
    waiting.delete(key);
    clearTimeout(entry.timer);
    removeFromBucket(entry);
    entry.controller.abort(reason);
    if (notify) onCancelled(entry.request, reason);
    onChange();
    entry.resolve(null);
    return true;
  };

  const drain = () => {
    while (!stopped && ready() && running.size < maxRunning && consumerOrder.length > 0) {
      const consumer = consumerOrder.shift(), bucket = consumerBuckets.get(consumer);
      const lane = bucket.laneOrder.shift(), queue = bucket.lanes.get(lane);
      const entry = queue.shift();
      if (queue.length) bucket.laneOrder.push(lane);
      else bucket.lanes.delete(lane);
      if (bucket.laneOrder.length) consumerOrder.push(consumer);
      else consumerBuckets.delete(consumer);
      waiting.delete(entry.key);
      clearTimeout(entry.timer);
      running.set(entry.key, entry.controller);
      entry.resolve(entry.controller);
    }
  };

  /**
   * Starts what it can, and while requests still wait beside a free slot (this host is deferring, or not ready) looks
   * again: readiness is the host's to change, and it need not announce that it did.
   */
  const resume = () => {
    drain();
    if (stalledTimer || stopped || !waiting.size || running.size >= maxRunning) return;
    stalledTimer = setTimeout(() => {
      stalledTimer = null;
      const before = waiting.size;
      resume();
      if (waiting.size !== before) onChange();
    }, STALLED_QUEUE_POLL_MS);
    stalledTimer.unref?.();
  };

  return Object.freeze({
    has: key => running.has(key) || waiting.has(key),
    counts: () => ({ running: running.size, queued: waiting.size }),
    /** No slot and no place to wait. */
    isFull: () => running.size >= maxRunning && waiting.size >= maxQueued,
    /** No place to wait, whether or not a slot is free. */
    isQueueFull: () => waiting.size >= maxQueued,
    /** Free slots a new request could take: none while any request waits, since a waiting request is owed the slot. */
    freeSlots: () => (waiting.size ? 0 : Math.max(0, maxRunning - running.size)),
    /** Takes a free slot at once, when nothing waits for it; null otherwise. */
    start(key) {
      if (running.size >= maxRunning || waiting.size > 0) return null;
      const controller = new AbortController();
      running.set(key, controller);
      return controller;
    },
    /** Waits for a slot. Resolves to the running request's controller, or null once it ended unrun. */
    enqueue: request => new Promise(resolve => {
      const { key, consumer, lane } = request;
      const entry = { key, consumer, lane, request, resolve, controller: new AbortController(),
        timer: setTimeout(() => cancel(key, new Error('Remote job deadline exceeded')), timeoutMs) };
      addToBucket(entry);
      waiting.set(key, entry);
      resume();
      onChange();
    }),
    /** Ends a waiting request; false when `key` is not waiting. */
    cancel,
    /** Asks a running request to stop. It keeps its slot until it is released. */
    abort: (key, reason) => running.get(key)?.abort(reason),
    /** Gives a running request's slot back and starts what waits for it. */
    release(key) {
      running.delete(key);
      resume();
    },
    resume,
    queuedKeys: () => [...waiting.keys()],
    runningKeys: () => [...running.keys()],
    /** Nothing starts from here on. Waiting requests are the caller's to cancel and running ones to abort. */
    stop() {
      stopped = true;
      clearTimeout(stalledTimer);
    }
  });
}
