/** Shared local projection of tool execution. These fields never enter a model message. */
const PHASES = new Set(['requested', 'running', 'retrying', 'returned', 'denied', 'failed', 'cancelled', 'skipped']);
const MAX_ROWS = 128;
const PRIVATE_FIELD = /api.?key|authorization|bearer|token|secret|passw|credential|cookie|private.?key|system.?prompt|reasoning|thought|source|^code$/i;
const MAX_DETAIL = 1200;

export const redactToolActivityText = text => text
  .replace(/<(think|analysis|reasoning)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi, '[reasoning omitted]')
  .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g, '[redacted]')
  .replace(/\b(?:sk-[a-z0-9_-]{8,}|gh[pousr]_[a-z0-9_]{12,}|eyJ[a-z0-9_-]+\.[a-z0-9_-]+\.[a-z0-9_-]+)\b/gi, '[redacted]')
  .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
  .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret|authorization|cookie)["']?\s*[:=]\s*["']?)[^\s,"';}]+/gi, '$1[redacted]')
  .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[redacted]@');

export function describeToolActivity(value) {
  try {
    if (value == null) return null;
    const clipped = (text, max) => text.length > max ? text.slice(0, max) + '…' : text;
    const bounded = (entry, depth) => {
      if (typeof entry === 'string') return clipped(redactToolActivityText(entry), MAX_DETAIL);
      if (depth >= 4 && entry !== null && typeof entry === 'object') return '[detail omitted]';
      if (Array.isArray(entry)) return entry.slice(0, 12).map(item => bounded(item, depth + 1));
      if (entry !== null && typeof entry === 'object') {
        const items = Object.entries(entry).slice(0, 12);
        return Object.fromEntries(items.map(([key, item]) => [key, PRIVATE_FIELD.test(key) ? '[redacted]' : bounded(item, depth + 1)]));
      }
      return typeof entry === 'boolean' || typeof entry === 'number' ? entry : null;
    };
    const detail = bounded(value, 0);
    return clipped(typeof detail === 'string' ? detail : JSON.stringify(detail, null, 2), MAX_DETAIL);
  } catch { return null; }
}

const isActivityEvent = event => event && typeof event.activityId === 'string' && event.activityId
  && typeof event.name === 'string' && Number.isSafeInteger(event.sequence) && PHASES.has(event.phase);

export function createToolActivityProjection(initial = []) {
  const rows = new Map();
  const accept = event => {
    if (!isActivityEvent(event)) return;
    const previous = rows.get(event.activityId);
    if (previous && previous.sequence >= event.sequence) return;
    rows.set(event.activityId, {
      activityId: event.activityId, name: event.name, sequence: event.sequence, phase: event.phase,
      callId: typeof event.callId === 'string' ? event.callId : null,
      attempt: Number.isSafeInteger(event.attempt) ? event.attempt : 0,
      duration: typeof event.duration === 'number' && Number.isFinite(event.duration) && event.duration >= 0 ? event.duration : null,
      args: typeof event.args === 'string' ? event.args.slice(0, MAX_DETAIL + 1) : previous?.args ?? null,
      output: typeof event.output === 'string' ? event.output.slice(0, MAX_DETAIL + 1) : null
    });
    if (rows.size > MAX_ROWS) rows.delete(rows.keys().next().value);
  };
  if (Array.isArray(initial)) initial.slice(-MAX_ROWS).forEach(accept);
  return { accept, snapshot: () => [...rows.values()].map(row => ({ ...row })) };
}

export function toolActivitySummary(row) {
  const label = { requested: 'Requested', running: 'Running', retrying: 'Retrying', returned: 'Returned',
    denied: 'Denied', failed: 'Failed', cancelled: 'Canceled', skipped: 'Skipped' }[row.phase] ?? 'Recorded';
  return [row.name, label, row.duration == null ? null : `${Math.round(row.duration)} ms`].filter(Boolean).join(' · ');
}
