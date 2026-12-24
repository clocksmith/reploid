/** Web search for conversations through a remote MCP server the person names in Settings.
 * Turning it on is the stored, revocable permission to send each question to that server; changing
 * the server turns it off again. When on, a send opts into retrieval (vendor/reploid/retrieval): the
 * server's search tool runs before the model and its results become the numbered sources. */
import { storageEventAffectsKey } from '../../../shared/instance.js';
import { parseSearchJson } from '../../../shared/infrastructure/search-response.js';
import { createMcpClient } from './mcp-client.js';
import { disclosureOrigin } from '../../../packages/reploid/src/retrieval/index.js';

import { isSearchUrl, WEB_SETTINGS } from '../config/web-settings.js';

export const WEB_SEARCH_STORAGE_KEY = WEB_SETTINGS.webSearch.storageKey;
const QUERY_ARGUMENTS = ['query', 'q', 'search', 'search_query', 'searchQuery', 'term', 'text', 'input'];
const COUNT_ARGUMENTS = ['numResults', 'num_results', 'count', 'max_results', 'maxResults', 'limit', 'n'];
const EXCERPT_FIELDS = ['text', 'content', 'snippet', 'description', 'summary', 'highlights', 'excerpt', 'body'];
const assert = (ok, message) => { if (!ok) throw new Error(message); };
const empty = Object.freeze({ enabled: false, url: WEB_SETTINGS.searchServer.defaultValue,
  token: '', tool: WEB_SETTINGS.searchTool.defaultValue, enabledAt: null, builtInProvider: '', credentialId: '', consentId: '' });

async function sha256(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text)));
  return 'sha256:' + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}
const host = url => { try { return new URL(url).host; } catch { return ''; } };
const clean = value => String(value).replace(/\s+/g, ' ').trim();

/** The tool to call and how to fill its arguments, from the server's tool list. */
export function chooseSearchTool(tools, preferred = '') {
  const queryArgument = tool => {
    const properties = tool?.inputSchema?.properties || {};
    return QUERY_ARGUMENTS.find(name => properties[name]?.type === 'string')
      || (tool?.inputSchema?.required || []).find(name => properties[name]?.type === 'string') || null;
  };
  const tool = preferred ? tools.find(item => item.name === preferred) : tools.find(item => /search/i.test(item.name) && queryArgument(item));
  if (!tool || !queryArgument(tool)) return null;
  const properties = tool.inputSchema?.properties || {};
  return { name: tool.name, query: queryArgument(tool),
    count: COUNT_ARGUMENTS.find(name => ['number', 'integer'].includes(properties[name]?.type)) || null };
}

/** Search results from a tool result: structured content, JSON text, "Title:/URL:" text blocks or markdown links. */
export function parseSearchResults(result) {
  const found = [];
  const take = item => {
    const url = [item.url, item.link, item.href, item.uri].find(value => typeof value === 'string' && /^https?:\/\//.test(value));
    const excerpt = EXCERPT_FIELDS.map(field => Array.isArray(item[field]) ? item[field].join(' ') : item[field])
      .find(value => typeof value === 'string' && value.trim());
    if (url && excerpt) found.push({ url, title: clean(item.title || item.name || url).slice(0, 1000), excerpt: clean(excerpt) });
  };
  const visit = value => {
    if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === 'object') {
      if (['url', 'link', 'href'].some(key => typeof value[key] === 'string')) take(value);
      else Object.values(value).forEach(visit);
    }
  };
  if (result?.structuredContent) visit(result.structuredContent);
  for (const block of result?.content || []) {
    if (block?.type === 'resource' && block.resource) take({ url: block.resource.uri, title: block.resource.name, text: block.resource.text });
    if (block?.type !== 'text' || typeof block.text !== 'string') continue;
    try { visit(parseSearchJson(block.text)); continue; } catch (error) { if (!(error instanceof SyntaxError)) throw error; }
    found.push(...parseTextResults(block.text));
  }
  const seen = new Set();
  return found.filter(item => !seen.has(item.url) && seen.add(item.url));
}

function parseTextResults(text) {
  const records = []; let current = null;
  for (const line of text.split(/\r?\n/)) {
    const field = line.match(/^\s*(?:[-*]\s*)?([A-Za-z ]{2,20}):\s*(.*)$/);
    const key = field?.[1].trim().toLowerCase();
    if (key === 'title') { current = { title: field[2], url: '', text: [] }; records.push(current); }
    else if (current && ['url', 'link', 'source'].includes(key)) current.url = field[2].trim();
    else if (current && field && EXCERPT_FIELDS.includes(key)) current.text.push(field[2]);
    else if (current && !field && line.trim() && !/^-{3,}$/.test(line.trim())) current.text.push(line);
  }
  const parsed = records.filter(record => /^https?:\/\//.test(record.url) && record.text.join(' ').trim())
    .map(record => ({ url: record.url, title: clean(record.title || record.url).slice(0, 1000), excerpt: clean(record.text.join(' ')) }));
  if (parsed.length) return parsed;
  // Markdown links with the text that follows each one.
  const links = [...text.matchAll(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g)];
  return links.map((link, index) => ({ url: link[2], title: clean(link[1]).slice(0, 1000),
    excerpt: clean(text.slice(link.index + link[0].length, links[index + 1]?.index ?? text.length)) || clean(link[1]) }));
}

/** Models the on-by-default search skips: Qwen 3.5 0.8B stated wrong facts with five sources in hand (2026-12-10). */
const DEFAULT_SEARCH_EXCLUDED_MODELS = Object.freeze([/^qwen-3-5-0-8b-/]);
/** Whether `setting` lets `model` search. A saved choice covers every model; the unsaved default skips the models above. */
export const defaultSearchCovers = (setting, model) => !model || !String(setting?.consentId || '').startsWith('default:')
  || !DEFAULT_SEARCH_EXCLUDED_MODELS.some(pattern => pattern.test(String(model.id || '')));

/** `defaultBuiltInProvider` is the built-in search a browser with no saved choice starts with, on: a name, or a
 * function giving the current one (a contributor's service can change). It is a default, not a stored permission:
 * nothing is written until the person changes the switch, and a saved off stays off.
 * The built-in route still has to be offered and named before any query is sent (product-session.js). */
export function createWebSearch({ storage = globalThis.localStorage, eventTarget, fetch, now = Date.now, defaultBuiltInProvider = '' } = {}) {
  let settings = { ...empty }, client = null, status = { state: 'idle', message: '' };
  let lastStored, closed = false, readFailed = false, writeFailed = false, defaulted = false;
  const listeners = new Set();
  const defaultProvider = () => { const name = typeof defaultBuiltInProvider === 'function' ? defaultBuiltInProvider() : defaultBuiltInProvider; return typeof name === 'string' ? name : ''; };
  // While no choice is saved, the default follows the provider offered now.
  const followDefault = () => {
    const name = defaulted ? defaultProvider() : '';
    if (defaulted && settings.builtInProvider !== name) settings = { ...empty, enabled: Boolean(name), builtInProvider: name, consentId: name ? `default:${name}` : '' };
    return settings;
  };
  const snapshot = () => ({ ...followDefault(), token: settings.token ? '••••' : '', hasToken: Boolean(settings.token),
    storageUnavailable: readFailed, defaulted, requested: settings.enabled, enabled: !readFailed && settings.enabled && (!settings.credentialId || !!settings.token),
    needsToken: !!settings.credentialId && !settings.token, recipient: host(settings.url), status: { ...status } });
  const notify = () => { for (const listener of listeners) listener(snapshot()); };
  const persist = () => {
    if (!storage) return;
    const { enabled, url, tool, enabledAt, credentialId, builtInProvider, consentId } = settings;
    const raw = JSON.stringify({ enabled, url, tool, enabledAt, builtInProvider, credentialId, consentId, requiresToken: !!credentialId });
    storage.setItem(WEB_SEARCH_STORAGE_KEY, raw);
    lastStored = raw;
    writeFailed = false;
  };
  // Read the current value, including at dispatch: storage events can arrive after a user presses Send.
  const refresh = () => {
    if (closed) return;
    let raw;
    try { raw = storage?.getItem(WEB_SEARCH_STORAGE_KEY) ?? null; } catch {
      if (!readFailed) { readFailed = true; notify(); }
      return;
    }
    const recovered = readFailed;
    readFailed = false;
    if (raw === lastStored) { if (recovered) notify(); return; }
    lastStored = raw;
    defaulted = raw === null && Boolean(defaultBuiltInProvider);
    if (defaulted) {
      settings = { ...empty }; followDefault();
      client = null; status = { state: 'idle', message: '' };
      notify();
      return;
    }
    let saved;
    try { saved = JSON.parse(raw || '{}'); } catch { saved = null; }
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) saved = {};
    const url = typeof saved.url === 'string' && isSearchUrl(saved.url) ? saved.url : '';
    const tool = typeof saved.tool === 'string' ? saved.tool : '';
    const builtInProvider = !saved.url && typeof saved.builtInProvider === 'string' ? saved.builtInProvider : '';
    const credentialId = typeof saved.credentialId === 'string' ? saved.credentialId : (saved.requiresToken || saved.token) ? 'legacy' : '';
    const token = credentialId && credentialId === settings.credentialId && url === settings.url ? settings.token : '';
    settings = { ...empty, url, tool, builtInProvider, credentialId, token, consentId: typeof saved.consentId === 'string' ? saved.consentId : '',
      enabled: saved.enabled === true && !('token' in saved) && Boolean(url || builtInProvider),
      enabledAt: Number.isFinite(saved.enabledAt) ? saved.enabledAt : null };
    client = null;
    status = { state: 'idle', message: '' };
    if ('token' in saved) {
      try { persist(); } catch { status = { state: 'failed', message: 'Could not remove the old saved credential. Clear site storage.' }; }
    }
    notify();
  };
  // Named profiles can inherit the original record. Remove its secret at the actual storage key.
  if (storage?.prefix && storage.raw) {
    try {
      const old = JSON.parse(storage.raw.getItem(WEB_SEARCH_STORAGE_KEY) || 'null');
      if (old && Object.hasOwn(old, 'token')) {
        old.requiresToken = Boolean(old.token || old.requiresToken);
        delete old.token;
        storage.raw.setItem(WEB_SEARCH_STORAGE_KEY, JSON.stringify({ ...old, enabled: false, consentId: '', enabledAt: null }));
      }
    } catch { /* refresh also checks the effective record and rejects unverifiable consent. */ }
  }
  refresh();
  const onStorage = event => {
    if (storageEventAffectsKey(storage, event, WEB_SEARCH_STORAGE_KEY)) refresh();
  };
  eventTarget?.addEventListener?.('storage', onStorage);
  const connection = () => {
    if (!client || client.url !== settings.url || client.token !== settings.token) {
      client = { url: settings.url, token: settings.token, mcp: createMcpClient({ url: settings.url, token: settings.token, ...(fetch ? { fetch } : {}) }) };
    }
    return client.mcp;
  };
  const save = next => {
    const previous = settings;
    defaulted = false;
    settings = { ...empty, ...next };
    try { persist(); } catch {
      writeFailed = true;
      settings = { ...previous, enabled: false, enabledAt: null, consentId: '' };
      status = { state: 'failed', message: 'Search is off in this tab. Could not save the change in this browser.' };
      notify();
      throw new Error(status.message);
    }
    if (status.state === 'failed') status = { state: 'idle', message: '' };
    notify();
  };
  async function resolveTool(signal, mcp = connection()) {
    const choice = chooseSearchTool(await mcp.listTools(signal), settings.tool);
    assert(choice, settings.tool ? `The server has no tool named ${settings.tool} with a text query` : 'The server offers no search tool with a text query');
    return choice;
  }

  const provider = Object.freeze({
    get id() { return `mcp-web-search:${host(settings.url) || 'unset'}`; },
    // The query leaves this computer for the person's own search server.
    // A queued search can detect reconfiguration even when the server hostname stays the same.
    get version() { refresh(); return settings.consentId ? `1.${settings.consentId}` : '1'; },
    supply: 'device',
    describeDisclosure({ operation, id, version }) {
      refresh();
      assert(operation === 'search' && id === provider.id && version === provider.version && snapshot().enabled && settings.url, 'Search recipient changed');
      return { schema: 'reploid.auxiliary-path/v1', id, version,
        hops: [{ recipient: disclosureOrigin(settings.url), placement: 'remote', disclosure: 'plaintext' }] };
    },
    async search(query, limits, signal) {
      refresh();
      assert(snapshot().enabled && settings.url, 'Web search is off');
      const consent = settings, mcp = connection();
      const tool = await resolveTool(signal, mcp);
      refresh();
      assert(settings === consent && snapshot().enabled, 'Search settings changed before sending the question');
      const args = { [tool.query]: query, ...(tool.count ? { [tool.count]: limits.maxResults } : {}) };
      const results = parseSearchResults(await mcp.callTool(tool.name, args, signal)).slice(0, limits.maxResults * 2);
      const retrievedAt = now();
      return Promise.all(results.map(async result => ({ sourceId: `web-${(await sha256(result.url)).slice(7, 23)}`,
        url: result.url, title: result.title, excerpt: result.excerpt.slice(0, limits.maxSourceCharacters * 2),
        retrievedAt, contentHash: await sha256(result.excerpt) })));
    }
  });

  return Object.freeze({
    provider,
    state() { refresh(); return snapshot(); },
    enabled() { refresh(); return snapshot().enabled && Boolean(settings.url); },
    /** Whether search is on, or comes on by default with the first computer that offers it. False once turned off. */
    wanted(model = null) { refresh(); return defaulted ? defaultSearchCovers({ consentId: 'default:' }, model) : snapshot().enabled; },
    close() {
      closed = true;
      eventTarget?.removeEventListener?.('storage', onStorage);
      listeners.clear();
      settings = { ...empty };
      client = null;
    },
    subscribe(listener) { listeners.add(listener); listener(snapshot()); return () => listeners.delete(listener); },
    /** A new server or credential turns search off: permission names the server it was given for. */
    configure(input = {}) {
      assert(!closed, 'Search session closed');
      refresh();
      const { url = settings.url, token, tool = settings.tool } = input;
      const trimmed = url.trim(), nextTool = tool.trim(), sameServer = trimmed === settings.url;
      assert(!trimmed || isSearchUrl(trimmed), 'Use an https:// MCP server URL (http:// only for localhost)');
      assert(trimmed || !token, 'Enter a server URL before an access token');
      const nextToken = token ?? (sameServer ? settings.token : '');
      const newCredential = token !== undefined && (nextToken !== settings.token || (!nextToken && !!settings.credentialId));
      const credentialId = newCredential ? (nextToken ? crypto.randomUUID() : '') : sameServer ? settings.credentialId : '';
      const changed = !sameServer || newCredential || nextTool !== settings.tool;
      if (!changed) return;
      client = null;
      status = { state: 'idle', message: '' };
      save({ ...settings, url: trimmed, token: nextToken, credentialId, tool: nextTool, builtInProvider: '', consentId: '', enabled: false, enabledAt: null });
    },
    setEnabled(enabled, { builtInProvider = '' } = {}) {
      assert(!closed, 'Search session closed');
      refresh(); followDefault();
      assert(!enabled || !readFailed, 'Browser storage is unavailable.');
      assert(!enabled || settings.url || builtInProvider, 'Add an MCP server URL first');
      assert(!enabled || !snapshot().needsToken, 'Enter the access token for this tab');
      const recipient = enabled && !settings.url ? builtInProvider : '';
      // An off before any computer has offered search is a choice too: unsaved, the default would turn search on later.
      if (!writeFailed && !defaulted && settings.enabled === Boolean(enabled) && recipient === settings.builtInProvider) return;
      save({ ...settings, enabled: Boolean(enabled), builtInProvider: recipient, enabledAt: enabled ? now() : null,
        consentId: enabled ? crypto.randomUUID() : '' });
    },
    /** Connects, lists tools and reports which one search would call. */
    async check(signal) {
      assert(!closed, 'Search session closed');
      refresh();
      const checked = settings;
      status = { state: 'checking', message: `Connecting to ${host(settings.url)}` }; notify();
      try {
        const tool = await resolveTool(signal);
        if (settings !== checked) return status;
        status = { state: 'ready', message: `Search uses ${tool.name} on ${host(settings.url)}` };
      } catch (error) { if (settings !== checked) return status; status = { state: 'failed', message: error.message }; }
      notify();
      return status;
    }
  });
}
