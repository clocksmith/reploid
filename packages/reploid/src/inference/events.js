/**
 * A run's events, kept while the run is. Each reader starts at the first event and has its own place.
 * `read(afterSequence)` leaves out the output.delta events up to that sequence, and the delivery events before it.
 */
export function eventChannel() {
  const log = [], waiting = new Set();
  let ended = false, failure = null, last = -1;
  const wake = () => { for (const resolve of waiting) resolve(); waiting.clear(); };
  const wanted = ({ event, after }, afterSequence) => {
    if (event.type === 'output.delta') return event.sequence > afterSequence;
    return event.type !== 'delivery' || after >= afterSequence;
  };
  const read = afterSequence => ({
    [Symbol.asyncIterator]() {
      let next = 0, stopped = false;
      const done = { value: undefined, done: true };
      return {
        async next() {
          for (;;) {
            if (stopped) return done;
            while (next < log.length) {
              const entry = log[next++];
              if (wanted(entry, afterSequence)) return { value: entry.event, done: false };
            }
            if (failure) throw failure;
            if (ended) return done;
            await new Promise(resolve => { waiting.add(resolve); });
          }
        },
        return() { stopped = true; wake(); return Promise.resolve(done); }
      };
    }
  });
  return {
    push(event) {
      if (ended) return;
      if (event.type === 'output.delta') last = event.sequence;
      log.push({ event, after: last });
      wake();
    },
    /** With an error, every reader gets the events so far and then that error: how the run ended is not known here. */
    end(error = null) { if (!ended) { ended = true; failure = error; wake(); } },
    read, events: read(-1)
  };
}
