// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@reploid/poolday-dom/testing';
import {
  ActionList,
  Button,
  Card,
  createSingleChoice,
  Disclosure,
  Notice,
  PooldayRoot,
  Text,
  type ChoiceInput,
} from '@reploid/poolday-ui';
import { Message } from '../../../apps/poolday-ui/src/features/chat/presentation/MessagesView';
import { ComposerBar } from '../../../apps/poolday-ui/src/features/chat/presentation/ComposerBar';
import type { ComposerView, ConversationCommands, MessageView } from '../../../apps/poolday-ui/src/features/chat/domain/conversation';
import { designIndex } from '../../../apps/poolday-ui/src/app/designIndex.generated';
import { composer as localComposer } from '../../fixtures/poolday-design/designFixtures';

afterEach(cleanup);

const noop = () => undefined;
const noopAsync = async () => undefined;

const baseCommands = new Proxy({}, { get: () => noop }) as ConversationCommands;

describe('Poolday design-system audit regressions', () => {
  it('activates numbered web citations and attachment citations, opening their disclosure and focusing the target', () => {
    const message: MessageView = {
      id: 'm1',
      role: 'assistant',
      content: 'See [1] for the web source and [D1:P1] for the file passage.',
      markdownTargets: [
        ['1', 'source-1'],
        ['D1:P1', 'doc-passage-1'],
      ],
      authorStatus: '',
      attemptId: null,
      activity: null,
      measurements: null,
      systemOnly: false,
      systemText: '',
      previousAttempts: [],
      sources: [{ number: 1, title: 'Example reference', url: 'https://example.test/ref', anchor: 'source-1' }],
      documents: null,
      question: null,
      retry: null,
      copy: false,
      error: null,
    };

    const { container } = render((scope) =>
      PooldayRoot(
        {
          children: [
            Disclosure({
              summary: 'notes.txt',
              children: Text({ variant: 'small', id: 'doc-passage-1', children: '[D1] Quoted attachment passage.' }),
            }),
            Message(
              {
                message,
                actions: { retryAttempt: noop, copyMessage: noopAsync, copyError: noopAsync, inspect: noop },
              },
              scope,
            ),
          ],
        },
        scope,
      ),
    );

    const webSource = container.querySelector('#source-1') as HTMLElement | null;
    expect(webSource).not.toBeNull();
    const webDetails = webSource?.closest('details') as HTMLDetailsElement;
    expect(webDetails.open).toBe(false);

    fireEvent.click(screen.getByRole('link', { name: '[1]' }));
    expect(webDetails.open).toBe(true);
    expect(document.activeElement).toBe(webSource);

    const attachmentTarget = container.querySelector('#doc-passage-1') as HTMLElement | null;
    expect(attachmentTarget).not.toBeNull();
    const attachmentDetails = attachmentTarget?.closest('details') as HTMLDetailsElement;
    expect(attachmentDetails.open).toBe(false);

    fireEvent.click(screen.getByRole('link', { name: '[D1:P1]' }));
    expect(attachmentDetails.open).toBe(true);
    expect(document.activeElement).toBe(attachmentTarget);
  });

  it('renders Card status metadata even when title is absent (Improve history card input)', () => {
    render((scope) =>
      PooldayRoot(
        {
          children: Card({
            status: 'Qwen 3.5 0.8B · Nov 29, 2026',
            children: Text({ children: 'Candidate passed 12/12 checks.' }),
          }),
        },
        scope,
      ),
    );
    expect(screen.getByText('Qwen 3.5 0.8B · Nov 29, 2026')).toBeTruthy();
    expect(screen.getByText('Candidate passed 12/12 checks.')).toBeTruthy();
  });

  it('renders Notice action even when status message text is empty (Composer next-action input)', () => {
    const onRetry = vi.fn();
    render((scope) =>
      PooldayRoot(
        {
          children: Notice({
            action: Button({ variant: 'quiet', label: 'Retry connection', onPress: onRetry }),
            children: null,
          }),
        },
        scope,
      ),
    );
    const retry = screen.getByRole('button', { name: 'Retry connection' });
    fireEvent.click(retry);
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('keeps Search out of the composer', () => {
    const composer: ComposerView = {
      ...localComposer,
      draft: '',
      placeholder: 'Ask anything',
      files: [],
      attachmentHelp: false,
      attachmentHelpText: '',
      executionSettingsReset: false,
      status: { text: '' },
      acquisition: { text: '', progress: null },
      nextAction: 'retry',
      nextLabels: { join: 'Join', reviewShared: 'Review', downloadLocal: 'Download', retry: 'Reconnect', retryPending: false },
      answerOnLabel: 'Answer on',
      chip: { ...localComposer.chip, visible: false, label: '', source: '', name: '', availability: 'ready', executionSource: 'network', activity: 'idle' },
      privacy: { caption: 'Standard', label: 'Who can read it', exposure: 'readers', disabled: false },
      disclosure: 'The answering computer can read your prompt.',
      stop: { visible: false },
      send: { visible: true, disabled: true, mode: 'none' },
    };

    render((scope) =>
      PooldayRoot(
        {
          children: ComposerBar({ composer, commands: baseCommands, focusSignal: 0, answerOnFocus: 0 }, scope),
        },
        scope,
      ),
    );

    expect(screen.queryByRole('button', { name: /search/i })).toBeNull();
    // Composer nextAction without status text is also visible in Notice.
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeTruthy();
  });

  it('tracks keyboard browsing consistently in SingleChoice segmented layout', () => {
    const onChange = vi.fn();
    let val: 'active' | 'archived' = 'active';
    const options = [
      { value: 'active' as const, title: 'Active' },
      { value: 'archived' as const, title: 'Archived' },
    ];
    const buildProps = () => ({
      layout: 'segmented' as const,
      label: 'History',
      value: val,
      onChange: (next: 'active' | 'archived', input: ChoiceInput) => {
        val = next;
        choice.update(buildProps());
        onChange(next, input);
      },
      options,
    });
    const choice = createSingleChoice<'active' | 'archived'>(buildProps());
    render((scope) => PooldayRoot({ children: choice.element }, scope));

    const group = screen.getByRole('radiogroup', { name: 'History' });
    fireEvent.keyDown(group, { key: 'ArrowRight' });
    fireEvent.click(screen.getByRole('radio', { name: 'Archived' }));
    expect(onChange).toHaveBeenLastCalledWith('archived', { browsing: true });

    fireEvent.pointerDown(group);
    fireEvent.click(screen.getByRole('radio', { name: 'Active' }));
    expect(onChange).toHaveBeenLastCalledWith('active', { browsing: false });
  });

  it('honors primary priority on both links and buttons in ActionList', () => {
    const onAction = vi.fn();
    render((scope) =>
      PooldayRoot(
        {
          children: ActionList({
            actions: [
              { id: 'computers', label: 'Open Computers', href: '/?view=computers', primary: true },
              { id: 'retry', label: 'Try again' },
            ],
            onAction,
          }),
        },
        scope,
      ),
    );

    const link = screen.getByRole('link', { name: 'Open Computers' });
    expect(link.className).toContain('btn-primary');
    const retry = screen.getByRole('button', { name: 'Try again' });
    expect(retry.className).toContain('btn-ghost');
    fireEvent.click(retry);
    expect(onAction).toHaveBeenCalledWith('retry');
  });

  it('tracks app-shell production usage, scopes Prism palette out of global tokens, and prunes unused primitives and tokens', () => {
    const byName = new Map(designIndex.primitives.map((p) => [p.name, p]));
    for (const removed of ['BrandLink', 'VisuallyHidden', 'Log', 'StatusDot', 'Readout']) {
      expect(byName.has(removed), removed).toBe(false);
    }
    expect(byName.get('Workspace')?.usage.production).toBeGreaterThan(0);
    expect(byName.get('Drawer')?.usage.production).toBeGreaterThan(0);
    expect(byName.get('Page')?.usage.production).toBeGreaterThan(0);
    expect(byName.get('ActionList')?.usage.production).toBeGreaterThan(0);
    expect(designIndex.tokens.some((token) => token.name.startsWith('--pool-prism-'))).toBe(false);
    for (const removedToken of ['--pool-size-48', '--pool-size-80', '--pool-text-micro']) {
      expect(designIndex.tokens.some((token) => token.name === removedToken), removedToken).toBe(false);
    }
    expect(designIndex.tokens.some((token) => token.name === '--pool-text-base')).toBe(true);
    expect(designIndex.tokens.filter((token) => token.uses === 0)).toEqual([]);
  });
});
