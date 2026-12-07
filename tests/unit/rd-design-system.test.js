// @vitest-environment happy-dom
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolveServedFile } from '../../server/browser-roots.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { linkCapsuleStyles } from '../../self/zero/boot.js';
import {
  buttonClass, createBadge, createDisclosure, createInputGroup, createMessageRow, createSpinner,
  mapReadinessState, renderBootErrorShell, renderBootLoadingShell, setTone, statusDotClass, toneClass
} from '../../self/ui/rd-components.js';
import { COLOR_LITERAL, literalViolations } from '../../scripts/lib/css-rules.js';

const poolClasses = root => [...root.querySelectorAll('*')].flatMap(node => [...node.classList]).filter(name => name.startsWith('pool-'));

afterEach(() => {
  document.head.innerHTML = '';
  document.body.innerHTML = '';
});

describe('RD components (Zero and X)', () => {
  it('compose RD classes and never Poolday classes', () => {
    expect(buttonClass('primary', 'zero-run')).toBe('btn btn-primary zero-run');
    expect(buttonClass('quiet')).toBe('btn btn-ghost');
    expect(toneClass('error')).toBe('tone-error');
    expect(statusDotClass({ state: 'waiting', phase: 'writing' })).toContain('dot-phase-writing');
    expect(statusDotClass({ state: 'unavailable' })).toContain('dot-open');

    const root = document.createElement('div');
    root.append(
      createBadge(document, { text: 'Ready', tone: 'ready' }),
      createSpinner(document, { label: 'Loading' }),
      createInputGroup(document, { tag: 'form', activity: 'executing', className: 'zero-composer' }),
      createDisclosure(document, { summary: 'Details', quiet: true }),
      createMessageRow(document, { role: 'user', author: 'You', text: 'hello' })
    );
    expect(root.querySelector('.badge.tone-ready').textContent).toBe('Ready');
    expect(root.querySelector('.spinner .spinner-ring')).toBeTruthy();
    expect(root.querySelector('.spinner .sr-only').textContent).toBe('Loading');
    expect(root.querySelector('form.input-group.composer.zero-composer').dataset.activity).toBe('executing');
    expect(root.querySelector('details.disclosure.disclosure-quiet > summary').textContent).toBe('Details');
    expect(root.querySelector('.message.message-user .message-text').textContent).toBe('hello');
    expect(poolClasses(root)).toEqual([]);
  });

  it('replaces the previous tone when a readiness state changes', () => {
    const badge = createBadge(document, { text: 'x', tone: 'pending' });
    setTone(badge, mapReadinessState('idle', 'opted-out').tone);
    expect([...badge.classList].filter(name => name.startsWith('tone-'))).toEqual(['tone-unavailable']);
  });

  it('render the boot loading and error shells from RD parts', () => {
    const mount = document.createElement('main');
    renderBootLoadingShell(mount, {
      title: 'Zero', status: 'Opening Zero', progress: { id: 'p', label: 'Hydration', value: 10, max: 100 }
    });
    expect(mount.querySelector('.boot-shell .panel.page-main')).toBeTruthy();
    expect(mount.querySelector('progress#p').value).toBe(10);
    const onRetry = vi.fn();
    renderBootErrorShell(mount, { title: 'Zero', message: 'Failed', onRetry });
    mount.querySelector('button').click();
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(mount.textContent).toContain('Failed');
    expect(poolClasses(mount)).toEqual([]);
  });
});

describe('Zero capsule stylesheets', () => {
  it('links the design system before Zero\'s own sheets, once each', () => {
    const existing = document.createElement('link');
    existing.rel = 'stylesheet';
    existing.href = '/styles/rd.css';
    document.head.append(existing);
    const source = { files: [{ path: 'zero/style.css' }, { path: 'zero/main.js' }, { path: 'styles/rd.css' }, { path: 'zero/poolday.css' }] };
    linkCapsuleStyles(document, source);
    linkCapsuleStyles(document, source);
    const hrefs = [...document.querySelectorAll('link[rel="stylesheet"]')].map(link => link.getAttribute('href'));
    // A saved capsule built with Poolday styles keeps them: it links what its verified source carries.
    expect(hrefs).toEqual(['/styles/rd.css', '/zero/style.css', '/zero/poolday.css']);
  });
});

describe('capsules saved before the RD split', () => {
  const { legacyCapsuleFiles } = JSON.parse(readFileSync('self/styles/rd.json', 'utf8'));

  it('keep every Poolday file they import served', () => {
    // Saved capsules import ui/poolday-primitives.js (which imports the control contract) and
    // link zero/poolday.css by URL; a 404 stops the capsule from booting.
    expect(Object.keys(legacyCapsuleFiles).sort()).toEqual(['ui/poolday-control-contract.js', 'ui/poolday-primitives.js', 'zero/poolday.css']);
    for (const servedPath of Object.keys(legacyCapsuleFiles)) expect(resolveServedFile(servedPath), servedPath).toBeTruthy();
    const imports = [...readFileSync(resolveServedFile('ui/poolday-primitives.js'), 'utf8').matchAll(/from '\.\/([^']+)'/g)].map(m => 'ui/' + m[1]);
    for (const servedPath of imports) expect(legacyCapsuleFiles, servedPath).toHaveProperty([servedPath]);
  });
});

describe('RD checks', () => {
  it('apply the shared literal policy with RD parameters', () => {
    expect(literalViolations('padding', '12px')).not.toEqual([]);
    expect(literalViolations('padding', 'var(--space-md)')).toEqual([]);
    expect(COLOR_LITERAL.test('#fff')).toBe(true);
    expect(literalViolations('max-height', '80vh')).toEqual([]);
  });

  it('pass on the repository: bundle, Zero/X stylesheets and the Poolday boundary', () => {
    const output = execFileSync(process.execPath, ['scripts/verify-rd-css.js'], { encoding: 'utf8' });
    expect(output).toMatch(/\[rd-css\] OK: \d+ tokens, \d+ Zero\/X stylesheets, Poolday boundary clean/);
  });
});
