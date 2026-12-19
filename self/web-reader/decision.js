// Keep short headings together with the text that follows, including the
// original line breaks. Every candidate is a literal slice of the document.
function appendExcerpt(result, text) {
  let rest = text.trim();
  while (rest.length > 280) {
    const slice = rest.slice(0, 280);
    let end = slice.lastIndexOf('. ') + 1;
    if (end < 100) end = slice.lastIndexOf(' ');
    if (end < 1) end = 280;
    result.push({ text: rest.slice(0, end) });
    rest = rest.slice(end).trimStart();
  }
  if (rest) result.push({ text: rest });
}

function passages(text) {
  const result = [];
  let start = 0;
  for (const match of text.matchAll(/\n+|$/g)) {
    if (match.index - start < 75 && match.index < text.length) continue;
    const excerpt = text.slice(start, match.index);
    if (match.index < text.length && excerpt.length < 200 && /:\n?[^\n]*$/.test(excerpt)) continue;
    appendExcerpt(result, excerpt);
    start = match.index + match[0].length;
  }
  return result;
}

// Keep model output separate from evidence. Only the tab can construct a
// Browse call or supply a passage. A model can choose poorly, but cannot
// invent a URL, page text or tool arguments.
function words(text) {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).map(word => word.replace(/s$/, ''));
}

// Fit a small local model's context. Prefer exact phrases, then distinctive
// query terms. Keep the original order on ties, including zero overlap.
function best(items, goal) {
  const terms = words(goal);
  const phrases = terms.slice(1).map((term, i) => ' ' + terms[i] + ' ' + term + ' ');
  const matches = items.map(item => {
    const tokens = words(item.text);
    const text = ' ' + tokens.join(' ') + ' ';
    const shared = phrases.filter(phrase => text.includes(phrase)).length;
    const hits = terms.filter(term => term.length > 2 && tokens.includes(term));
    return { item, shared, hits };
  });
  const counts = new Map();
  for (const { hits } of matches) for (const term of hits) counts.set(term, (counts.get(term) || 0) + 1);
  const score = row => row.hits.reduce((sum, term) => sum + 1 / counts.get(term), row.shared * 2);
  matches.sort((a, b) => score(b) - score(a));
  return matches.filter(row => row.item.id || row.shared === matches[0].shared).slice(0, 6).map(row => row.item);
}

function candidateLinks(links, goal, explicit) {
  const items = links.map(link => ({ id: link.id, text: link.label, host: new URL(link.url).hostname }));
  if (explicit) {
    const name = words(goal).slice(/^go to /i.test(goal) ? 2 : 1).join(' ');
    const matches = items.filter(item => words(item.text).join(' ') === name);
    if (matches.length) return matches.slice(0, 6);
    const prefixes = items.filter(item => words(item.text).join(' ').startsWith(name + ' '));
    if (prefixes.length && name.includes(' ')) return prefixes.slice(0, 6);
  }
  return best(items, goal);
}

function choices(page, question, step, final) {
  const parts = question.trim().split(/(?<=[.!?])\s+/);
  const instructions = [];
  while (parts.length && /^(?:follow|open|visit|go to)\s/i.test(parts[0])) instructions.push(parts.shift());
  const open = instructions[step];
  const goal = open || parts.join(' ') || question;
  const links = page.remaining && !final && (open || !instructions.length)
    ? candidateLinks(page.links, goal, Boolean(open)) : [];
  const quotes = open ? [] : best(passages(page.text.slice(0, 4000)), goal);
  const options = [...links, ...quotes].map((item, index) => {
    const prefix = item.id ? 'Open ' : 'Quote ';
    return { ...item, action: prefix + item.text.replace(/\s+/g, ' ').slice(0, 56) + ' [' + (index + 1) + ']' };
  });
  return { goal, options };
}

export async function decideFromPage({ page, question, sessionId, step = 0, final = false, signal, view, provider }) {
  const { goal, options } = choices(page, question, step, final);
  const noMatch = { content: 'No matching passage found on this page.' };
  if (!options.length) return noMatch;
  const { snapshotId, title } = page;
  const reply = await provider.decide({
    sessionId, snapshotId, title, request: goal,
    options: options.map(({ action, id, text, host }) => ({ action, id, text: text.slice(0, 280), host }))
  }, signal);
  signal.throwIfAborted();
  if (reply.snapshotId !== snapshotId || view()?.snapshotId !== snapshotId) {
    throw new Error('The page changed during the decision. Ask again on the current page.');
  }
  if (provider.mode === 'connected' && typeof reply.content === 'string' && reply.content.trim() && !reply.action) {
    return { content: reply.content };
  }
  if (reply.action === 'No match') return noMatch;
  const selected = options.find(option => option.action === reply.action);
  if (!selected) throw new Error('The model did not choose a current link or passage.');
  if (selected.id) return { content: '', toolCalls: [{ name: 'Browse', args: { link: selected.id } }] };
  return { content: selected.text };
}

export function inferenceProvider(params) {
  const mode = params.get('mode');
  const key = params.get('key');
  const port = Number(params.get('port'));
  if (!mode && !key && !params.has('port')) return null;
  if (!['llama', 'connected'].includes(mode) || !/^[\w-]{43}$/.test(key) ||
      !Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid link. Reopen the private link from the terminal.');
  const endpoint = 'http://127.0.0.1:' + port + '/v1/decision';
  async function decide(body, signal) {
    const lifetime = AbortSignal.any([signal, AbortSignal.timeout(50000)]);
    try {
      const response = await fetch(endpoint, {
        method: 'POST', mode: 'cors', signal: lifetime, redirect: 'error', credentials: 'omit',
        referrerPolicy: 'no-referrer', cache: 'no-store', body: JSON.stringify({ ...body, mode }),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key }
      });
      if (response.status === 403) throw new Error('Reopen the private link from your terminal.');
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'The inference connection failed.');
      if (result.mode !== mode) throw new Error('Unexpected provider. Reopen the private link from the terminal.');
      return result;
    } catch (error) {
      signal.throwIfAborted();
      if (lifetime.aborted) throw new Error('The inference request timed out. Try again.');
      if (error instanceof TypeError) throw new Error('Cannot reach local inference. Check the terminal and browser local network permission.');
      throw error;
    }
  }
  return { mode, port, decide };
}
