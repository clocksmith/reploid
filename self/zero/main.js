import { createZeroTools } from './tools.js';
import { createZeroProvider } from './provider.js';
import { exportZeroImage } from './image.js';

export function selectZeroConfig(config, hostname = globalThis.location?.hostname, search = globalThis.location?.search) {
  const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(hostname);
  const requested = new URLSearchParams(search).get('provider');
  const settings = { ...config, ...(local && requested === 'external' ? config.localProvider : {}) };
  delete settings.localProvider;
  return settings;
}

/** Saved configuration selects the two capsules; no DI graph or background seed. */
export async function main({ store, mount, source, config, query = '', host = null }) {
  const [agentModule, uiModule] = await Promise.all([
    import('/' + config.agent + query), import('/' + config.ui + query)
  ]);
  const settings = selectZeroConfig(config);
  const tools = await createZeroTools({ VFS: store, source });
  const provider = createZeroProvider();
  let agent, ui;
  try {
    const restored = await tools.restore();
    agent = await agentModule.createZeroAgent({ store, tools, config: settings, extensions: host?.extensions,
      provider, onChange: state => ui?.render(state) });
    ui = uiModule.mountZero(mount, {
      agent, config: settings, source, restored, provider,
      exportSource: () => exportZeroImage(store, { includeTools: true }),
      ...(host ? { host } : {})
    });
    ui.render(agent.snapshot());
    const dispose = async () => { await agent.dispose(); await provider.dispose(); ui.dispose(); store.close(); };
    host?.onReady?.({ agent, tools, ui, store, dispose });
    return { agent, tools, dispose };
  } catch (error) {
    await agent?.dispose();
    await provider.dispose();
    await tools.dispose();
    ui?.dispose();
    throw error;
  }
}
