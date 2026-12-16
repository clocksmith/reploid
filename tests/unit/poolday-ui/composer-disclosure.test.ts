// @vitest-environment happy-dom
import { cleanup, render, screen } from '@reploid/poolday-dom/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { composer as localComposer } from '../../fixtures/poolday-design/designFixtures';
import type { ComposerView, ConversationCommands } from '../../../apps/poolday-ui/src/features/chat/domain/conversation';
import { ComposerBar } from '../../../apps/poolday-ui/src/features/chat/presentation/ComposerBar';

afterEach(cleanup);

const commands = new Proxy({}, { get: () => () => undefined }) as ConversationCommands;
const contributors = { ...localComposer.chip, source: 'Contributors', name: 'Gemma 27B', executionSource: 'network' as const, label: 'Answer on Contributors · Gemma 27B, Ready' };
const shared = {
  ...localComposer,
  chip: contributors,
  route: { ...localComposer.route, destination: 'contributors', computer: 'Contributors' },
  privacy: { label: 'Who can read it: Standard', caption: 'Shared computer', exposure: 'readers', disabled: false },
  disclosure: 'The answering computer can read your prompt.',
} as const;

// Each remote route as the host's conversation controller words it (apps/poolday/host/decisions/conversation-controller.js).
const remoteRoutes: ReadonlyArray<readonly [route: string, view: ComposerView]> = [
  ['public contributors', shared],
  ['private computers', { ...shared, chip: { ...contributors, source: 'Your private computers' }, privacy: { ...shared.privacy, caption: 'Private pool' },
    status: { text: 'This answer costs at most 48 service credits.' } }],
  ['a split route', { ...shared, privacy: { ...shared.privacy, caption: 'Several computers' }, disclosure: 'Computers on this route can read the input for their own stages.' }],
];
const localRoute: ComposerView = { ...localComposer, disclosure: 'Nothing leaves this computer.' };

const mount = (view: ComposerView) =>
  render((scope) => ComposerBar({ composer: view, commands, focusSignal: 0, answerOnFocus: 0 }, scope));
const disclosure = () => document.querySelector('[data-composer-audience]') as HTMLElement;

describe('ComposerBar prompt disclosure', () => {
  for (const [route, view] of remoteRoutes) {
    it(`states the readers once on ${route} alongside the privacy control`, () => {
      mount(view);
      expect(screen.getByText(view.disclosure)).toBe(disclosure());
      expect(screen.getByRole('textbox', { name: 'Message' }).getAttribute('aria-describedby')?.split(' ')).toContain(disclosure().id);
      expect(document.querySelector('[data-open-privacy]')?.textContent).toBe(view.privacy.caption);
    });
  }

  it('shows the local disclosure when running on this computer', () => {
    mount({ ...localRoute, status: { text: '' } });
    expect(disclosure().textContent).toBe(localRoute.disclosure);
    expect(screen.getByRole('textbox', { name: 'Message' }).getAttribute('aria-describedby')).toBe(disclosure().id);
  });

  it('gives a queued draft one status and one action without losing its reader disclosure', () => {
    mount({
      ...remoteRoutes[0]![1],
      route: { ...remoteRoutes[0]![1].route, status: 'queued', send: 'none' },
      status: { text: 'Waiting for a computer.' },
      acquisition: { text: 'Checking model files.', progress: { value: 1, max: 2 } },
      nextAction: 'cancel-queued',
      optionalAction: 'download-local',
      send: { visible: true, disabled: true, mode: 'none' },
    });
    const row = document.querySelector('[data-composer-status-row]')!;
    expect(row.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(row.textContent).toContain('Waiting for a computer.');
    expect(row.querySelectorAll('button')).toHaveLength(1);
    expect(document.querySelector('[data-optional-download]')).toBeNull();
    expect(document.querySelector('[data-open-model]')?.textContent).toBe('Gemma 27B');
    expect(document.querySelector('[data-open-privacy]')?.textContent).toBe(shared.privacy.caption);
    expect(disclosure().textContent).toBe(shared.disclosure);
  });

  it('does not bring back the status area when switching to contributors', () => {
    const { rerender } = mount(localRoute);
    rerender((scope) => ComposerBar({ composer: remoteRoutes[0]![1], commands, focusSignal: 0, answerOnFocus: 0 }, scope));
    expect(disclosure().textContent).toBe(shared.disclosure);
    expect(document.querySelector('[data-composer-status-row]')).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Message' }).getAttribute('aria-describedby')).toBe(disclosure().id);
  });

  it('uses the private computer consent notice for the entire disclosure without repeating the label below', () => {
    const consent = { executor: 'Studio', disclosure: `Studio. ${shared.disclosure}`, ceiling: '10 credits', disconnect: 'Execution stops.' };
    mount({ ...shared, consent });
    expect(document.querySelectorAll('[data-composer-audience]')).toHaveLength(1);
    expect(disclosure().closest('[data-composer-consent]')).not.toBeNull();
    expect(disclosure().textContent).toBe(consent.disclosure);
    expect(screen.getByRole('textbox', { name: 'Message' }).getAttribute('aria-describedby')).toBe(disclosure().id);
    expect(screen.queryByText(shared.disclosure)).toBeNull();
  });
});
