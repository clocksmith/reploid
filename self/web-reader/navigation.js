import { extractPage, fetchPage, publicUrl } from './pages.js';

export function createNavigation({ start, render = extractPage, read = fetchPage, singleSite = false, maxPages = 12 }) {
  const entry = publicUrl(start);
  const session = crypto.randomUUID();
  const history = [];
  let revision = 0;
  let remaining = maxPages;
  let busy = false;

  function view() {
    const current = history.at(-1);
    if (!current) return null;
    return { ...current, revision, snapshotId: session + '.' + revision, remaining, back: history.length > 1,
      links: current.links.map((link, index) => ({ ...link, id: revision + '.' + (index + 1) })) };
  }

  async function navigate(action, signal) {
    signal.throwIfAborted();
    if (busy) throw new Error('A page is already loading.');
    const current = view();
    if (action === 'read' && current) return current;
    if (action === 'back' && current?.back) {
      history.pop();
      revision++;
      return view();
    }
    const url = !current && action === 'read' ? entry.href : current?.links.find(link => link.id === action)?.url;
    if (!url) throw new Error('Choose a link from the current page.');
    if (!remaining) throw new Error('Page budget reached. Start a new session to continue.');
    remaining--;
    busy = true;
    try {
      const source = await read(url, { signal });
      signal.throwIfAborted();
      if (source.url !== url) throw new Error('The destination changed. Open its final address directly.');
      const data = await render(source, singleSite);
      signal.throwIfAborted();
      history.push({ ...data, url });
      revision++;
      return view();
    } finally {
      busy = false;
    }
  }
  return { navigate, view, get remaining() { return remaining; } };
}
