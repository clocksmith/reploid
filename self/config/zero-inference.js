/** Operator-configured inference proxy for the legacy boot wizard. */
export const DEFAULT_PROXY_MODEL = 'gemini-3.8-flash';
export const DEFAULT_PROXY_PROVIDER = 'gemini';
export const buildZeroProxyConfig = (current = {}) => ({
  url: current.serverType === 'reploid' ? current.url || '' : '',
  serverType: 'reploid',
  provider: current.provider || DEFAULT_PROXY_PROVIDER,
  model: current.model || DEFAULT_PROXY_MODEL
});
const baseUrl = url => String(url || '').replace(/\/$/, '');
export const getProxyHealthEndpoint = url => `${baseUrl(url)}/api/health`;
export const getProxyChatEndpoint = url => `${baseUrl(url)}/api/chat`;
