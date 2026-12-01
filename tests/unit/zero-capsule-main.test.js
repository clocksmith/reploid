import { describe, expect, it } from 'vitest';
import { selectZeroConfig } from '../../self/zero/main.js';
import config from '../../self/zero/config.json';

describe('compact Zero provider selection', () => {
  it.each(['localhost', '127.0.0.1', '::1', '[::1]'])('uses the mesh unless the local operator selects the connected agent on %s', host => {
    expect(selectZeroConfig(config, host)).toMatchObject({ provider: 'reploid' });
    expect(selectZeroConfig(config, host, '?provider=external')).toMatchObject({ provider: 'external', id: 'connected-agent' });
  });
  it.each(['replo.id', 'copy.example', '127.0.0.1.evil.example'])('uses the network on public hosts, regardless of a local provider parameter: %s', host => {
    expect(selectZeroConfig(config, host, '?provider=external')).toMatchObject({ provider: 'reploid' });
  });
  it('does not mutate saved defaults or silently import legacy global provider settings', () => {
    const before = JSON.stringify(config);
    const selected = selectZeroConfig(config, 'localhost');
    expect(selected).not.toHaveProperty('localProvider');
    selected.provider = 'changed';
    expect(JSON.stringify(config)).toBe(before);
  });
});
