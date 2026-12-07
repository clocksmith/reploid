// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountZero } from '../../self/zero/ui.js';
import { resolveServedFile } from '../../server/browser-roots.js';

const turn = () => new Promise(resolve => setTimeout(resolve, 0));
function setup(overrides = {}) {
  document.body.innerHTML = '<main id="app"></main>';
  document.head.innerHTML = '<style id="zero-capsule-style"></style>';
  const agent = { run: vi.fn(async () => ({ status: 'completed' })), stop: vi.fn(async () => {}), ...overrides };
  const exportSource = vi.fn(async () => ({ schema: 'reploid.zero.image/v1' }));
  const ui = mountZero(document.querySelector('main'), { agent, exportSource,
    config: { provider: 'external', maxIterations: 12 }, source: { files: [1, 2] }, restored: { rejected: [] } });
  const render = (status, messages = [], error = null) => ui.render({ status, messages, error });
  render('idle');
  return { ui, agent, render, exportSource, prompt: document.querySelector('textarea'),
    form: document.querySelector('form'), send: document.querySelector('button[type=submit]'), stop: document.querySelector('.zero-controls button[type=button]'), exportButton: document.querySelector('.zero-inspect-body button') };
}
afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren(); document.head.replaceChildren(); });

describe('compact Zero conversation surface', () => {
  it('keeps conversation and prompt visible, with tool code and source details collapsed', () => {
    const { render, prompt } = setup();
    render('completed', [{ role: 'user', content: '<script>bad()</script>' },
      { role: 'assistant', content: 'Built the fixture.' }, { role: 'tool', name: 'Echo', content: 'raw result' }]);
    expect(document.querySelector('script')).toBeNull();
    expect(document.querySelector('[role=log]').textContent).toContain('<script>bad()</script>');
    expect([...document.querySelectorAll('details')].every(node => !node.open)).toBe(true);
    expect(document.querySelector('form label').htmlFor).toBe(prompt.id);
    expect(document.querySelector('.zero-inspect-panel').textContent).toContain('Connected agent');
    expect(document.body.textContent).toContain('not arbitrary-code isolation');
  });

  it('applies only the current state and preserves stop/error controls across transitions', () => {
    const { render, send, stop } = setup();
    for (const state of ['thinking', 'running', 'stopping', 'stopped', 'error', 'idle', 'completed', 'disposed']) {
      render(state, [], state === 'error' ? 'Verifier unavailable' : null);
      expect(document.querySelector('[role=status]').dataset.state).toBe(state);
      expect(send.disabled).toBe(['thinking', 'running', 'stopping', 'disposed'].includes(state));
      expect(stop.disabled).toBe(!['thinking', 'running'].includes(state));
      expect(document.querySelector('[role=alert]').textContent).toBe(state === 'error' ? 'Verifier unavailable' : '');
    }
  });

  it('submits once, stops the active run, and does not discard an edited draft', async () => {
    let finish;
    const { agent, prompt, form, stop, render } = setup({ run: vi.fn(() => new Promise(resolve => { finish = resolve; })) });
    prompt.value = 'first goal';
    const first = form.onsubmit({ preventDefault() {} });
    await form.onsubmit({ preventDefault() {} });
    expect(agent.run).toHaveBeenCalledTimes(1);
    render('thinking');
    stop.click();
    await turn();
    expect(agent.stop).toHaveBeenCalledTimes(1);
    prompt.value = 'next goal';
    finish({ status: 'completed' });
    await first;
    expect(prompt.value).toBe('next goal');
  });

  it('keeps a stopped prompt and renders rejected provider or verifier errors', async () => {
    const { agent, prompt, form } = setup({ run: vi.fn(async () => ({ status: 'stopped' })) });
    prompt.value = 'retained goal';
    await form.onsubmit({ preventDefault() {} });
    expect(prompt.value).toBe('retained goal');
    agent.run.mockRejectedValueOnce(new Error('Verification is unavailable'));
    await form.onsubmit({ preventDefault() {} });
    expect(document.querySelector('[role=alert] p').textContent).toBe('Verification is unavailable');
  });

  it('downloads only the source API result, and disposal removes action handlers', async () => {
    const { ui, exportSource, exportButton, prompt, form, agent } = setup();
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:source');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    exportButton.click();
    await turn();
    expect(exportSource).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledTimes(1);
    expect(click.mock.instances[0].download).toBe('zero-source.json');
    ui.dispose();
    prompt.value = 'ignored';
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(agent.run).not.toHaveBeenCalled();
    expect(document.querySelector('.zero-capsule')).toBeNull();
  });

  it('parses restrained state-only animations and the reduced-motion override', () => {
    const css = readFileSync(resolveServedFile('styles/rd.css'), 'utf8');
    expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?animation-duration:\s*var\(--duration-instant\)\s*!important/);
    expect(css).toContain('.spinner-ring');
    expect(css).not.toMatch(/--pool-/);
    expect(new Set(css.match(/\.pool-[\w-]+/g))).toEqual(new Set(['.pool-home']));
    expect(readFileSync(resolveServedFile('zero/style.css'), 'utf8')).not.toContain('@keyframes');
  });
});
