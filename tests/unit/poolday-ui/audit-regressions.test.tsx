import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ActionList, Button, Card, Disclosure, Notice, PooldayRoot, SingleChoice, Text } from '@reploid/poolday-ui';
import { Message } from '../../../apps/poolday-react/src/features/chat/presentation/MessagesView';
import { ComposerBar } from '../../../apps/poolday-react/src/features/chat/presentation/ComposerBar';
import type { ComposerView, ConversationCommands, MessageView } from '../../../apps/poolday-react/src/features/chat/domain/conversation';
import { designIndex } from '../../../apps/poolday-react/src/app/designIndex.generated';

const noop = () => undefined;
const noopAsync = async () => undefined;

const baseCommands: ConversationCommands = {
  setDraft: noop,
  attach: noop,
  removeFile: noop,
  showAttachmentHelp: noop,
  toggleSearch: noop,
  send: noop,
  stop: noop,
  openSheet: noop,
  closeSheet: noop,
  pickOption: noop,
  commitOption: noop,
  downloadFromSheet: noop,
  openPrivacy: noop,
  closePrivacy: noop,
  setOwnDevices: noop,
  pickRoute: noop,
  pickProtection: noop,
  applyPrivacy: noop,
  closeDownload: noop,
  selectDownloadModel: noop,
  setDownloadSharing: noop,
  confirmDownload: noop,
  retryDownloadCheck: noop,
  approveRemote: noop,
  declineRemote: noop,
  joinHost: noop,
  cancelDownload: noop,
  cancelQueuedSend: noop,
  reviewSharedModel: noop,
  reviewNetworkExecution: noop,
  downloadLocal: noop,
  retryConnection: noop,
  newThread: noop,
  selectThread: noop,
  showArchived: noop,
  openRename: noop,
  closeRename: noop,
  commitRename: noop,
  archiveThread: noop,
  retryAttempt: noop,
  copyMessage: noopAsync,
  copyError: noopAsync,
  setDraftContext: noop,
  startSharing: noop,
};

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
      error: false,
    };

    const { container } = render(
      <PooldayRoot>
        <Disclosure summary="notes.txt">
          <Text variant="small" id="doc-passage-1">
            [D1] Quoted attachment passage.
          </Text>
        </Disclosure>
        <Message
          message={message}
          actions={{ retryAttempt: noop, copyMessage: noopAsync, copyError: noopAsync, stop: noop, inspect: noop }}
        />
      </PooldayRoot>,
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
    render(
      <PooldayRoot>
        <Card status="Qwen 3.5 0.8B · Nov 29, 2026">
          <Text>Candidate passed 12/12 checks.</Text>
        </Card>
      </PooldayRoot>,
    );
    expect(screen.getByText('Qwen 3.5 0.8B · Nov 29, 2026')).toBeTruthy();
    expect(screen.getByText('Candidate passed 12/12 checks.')).toBeTruthy();
  });

  it('renders Notice action even when status message text is empty (Composer next-action input)', () => {
    const onRetry = vi.fn();
    render(
      <PooldayRoot>
        <Notice action={<Button variant="quiet" label="Retry connection" onPress={onRetry} />}>
          {null}
        </Notice>
      </PooldayRoot>,
    );
    const retry = screen.getByRole('button', { name: 'Retry connection' });
    fireEvent.click(retry);
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('renders Composer Search as an IconButton with tooltip and icon-button sizing', () => {
    const toggleSearch = vi.fn();
    const composer: ComposerView = {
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
      search: { visible: true, pressed: true },
      searchLabel: 'Search the web for this answer',
      answerOnLabel: 'Answer on',
      chip: { visible: false, label: '', source: '', name: '', availability: 'ready', caption: '', executionSource: 'network', activity: 'idle' },
      route: { status: 'ready' },
      privacy: { caption: 'Standard', label: 'Who can read it', disabled: false },
      disclosure: 'The answering computer can read your prompt.',
      stop: { visible: false },
      send: { disabled: true, mode: 'none' },
    };

    render(
      <PooldayRoot>
        <ComposerBar composer={composer} commands={{ ...baseCommands, toggleSearch }} focusSignal={0} answerOnFocus={0} />
      </PooldayRoot>,
    );

    const searchBtn = screen.getByRole('button', { name: 'Search the web for this answer' });
    expect(searchBtn.className).toContain('pool-icon');
    expect(searchBtn.getAttribute('title')).toBe('Search the web for this answer');
    expect(searchBtn.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(searchBtn);
    expect(toggleSearch).toHaveBeenCalledOnce();
    // Composer nextAction without status text is also visible in Notice.
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeTruthy();
  });

  it('tracks keyboard browsing consistently in SingleChoice segmented layout', () => {
    const onChange = vi.fn();
    function SegmentedHost() {
      const [val, setVal] = useState<'active' | 'archived'>('active');
      return (
        <PooldayRoot>
          <SingleChoice
            layout="segmented"
            label="History"
            value={val}
            onChange={(next, input) => {
              setVal(next);
              onChange(next, input);
            }}
            options={[
              { value: 'active', title: 'Active' },
              { value: 'archived', title: 'Archived' },
            ]}
          />
        </PooldayRoot>
      );
    }
    render(<SegmentedHost />);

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
    render(
      <PooldayRoot>
        <ActionList
          actions={[
            { id: 'computers', label: 'Open Computers', href: '/?view=computers', primary: true },
            { id: 'retry', label: 'Try again' },
          ]}
          onAction={onAction}
        />
      </PooldayRoot>,
    );

    const link = screen.getByRole('link', { name: 'Open Computers' });
    expect(link.className).toContain('btn-primary');
    const retry = screen.getByRole('button', { name: 'Try again' });
    expect(retry.className).toContain('btn-ghost');
    fireEvent.click(retry);
    expect(onAction).toHaveBeenCalledWith('retry');
  });

  it('tracks app-shell production usage, scopes Prism palette out of global tokens, and prunes BrandLink', () => {
    const byName = new Map(designIndex.primitives.map((p) => [p.name, p]));
    expect(byName.has('BrandLink')).toBe(false);
    expect(byName.get('Workspace')?.usage.production).toBeGreaterThan(0);
    expect(byName.get('Drawer')?.usage.production).toBeGreaterThan(0);
    expect(byName.get('Page')?.usage.production).toBeGreaterThan(0);
    expect(byName.get('ActionList')?.usage.production).toBeGreaterThan(0);
    expect(designIndex.tokens.some((token) => token.name.startsWith('--pool-prism-'))).toBe(false);
    expect(designIndex.tokens.some((token) => token.name === '--pool-text-base')).toBe(true);
    expect(designIndex.tokens.filter((token) => token.uses === 0)).toEqual([]);
  });
});
