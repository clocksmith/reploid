// @vitest-environment happy-dom
// The shipped conversation screens (ChatWorkspace and the Threads drawer) on the host's conversation controller
// over an in-memory session with the host session's shape: what a person does, and what the screens then show.
import { act, cleanup, render, screen, waitFor, within } from '@reploid/poolday-dom/testing';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDemoChat } from '../../fixtures/poolday-design/demoChat';
import { createConversation } from '../../../apps/poolday-ui/src/features/chat/infrastructure/conversation';
import { ChatWorkspace } from '../../../apps/poolday-ui/src/features/chat/presentation/ChatWorkspace';
import { openConversation } from '../../../apps/poolday-ui/src/features/chat/presentation/conversationContext';
import { modelFamilyGroups } from '../../../apps/poolday-ui/src/features/chat/presentation/modelFamilyGroups';
import { ThreadsPanel } from '../../../apps/poolday-ui/src/features/chat/presentation/ThreadsPanel';

beforeEach(() => localStorage.clear());
afterEach(cleanup);

function mount(options: Parameters<typeof createDemoChat>[0] = {}) {
  const demo = createDemoChat({ answerDelayMs: 5, ...options });
  render((scope) => {
    const port = openConversation(scope, () => createConversation({ host: { chat: demo.chat } }));
    return [
      ChatWorkspace({ port }, scope),
      ThreadsPanel({ port, onDone: () => undefined }, scope),
    ];
  });
  return demo;
}

const composer = () => screen.getByRole('textbox', { name: 'Message' });
const answerOn = () => screen.getByRole('button', { name: /^Answer on/ });
const sheet = () => document.querySelector('[data-model-picker]') as HTMLElement;
const transcript = () => screen.getByRole('log', { name: 'Messages' });

async function openSheet() {
  await userEvent.click(answerOn());
  await waitFor(() => expect(sheet().hasAttribute('open')).toBe(true));
  return sheet();
}

async function closeSheet() {
  await userEvent.click(within(sheet()).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(sheet().hasAttribute('open')).toBe(false));
}

async function send(text: string) {
  await userEvent.type(composer(), `${text}{Enter}`);
}

describe('ChatWorkspace', () => {
  it('sends a draft on this computer when chosen and shows the answer with its measurements', async () => {
    const demo = mount();
    const picker = await openSheet();
    await userEvent.click(within(picker).getByRole('radio', { name: 'This computer' }));
    await closeSheet();
    await waitFor(() => expect(answerOn().getAttribute('aria-label')).toBe('Answer on This computer · Qwen 3.5 2B, Ready'));
    expect(document.querySelector('[data-composer-audience]')?.textContent).toBe('Runs on this computer');
    await send('Explain ocean tides.');
    await waitFor(() => expect(within(transcript()).getByText('A synthetic answer to: Explain ocean tides.')).toBeTruthy());
    expect(demo.chat.getState().activeThread?.attempts).toMatchObject([{ execution: { placement: 'local-webgpu' } }]);
    expect(within(transcript()).getByLabelText('Your message').textContent).toBe('Explain ocean tides.');
    // One line says who answered; the receipt and measurements are listed inside Activity.
    expect(transcript().querySelector('[data-execution-trigger]')?.textContent).toBe('Answered on this computer · Qwen 3.5 2B');
    const details = [...transcript().querySelectorAll('[data-answer-detail]')].map((row) => row.textContent);
    expect(details).toEqual(expect.arrayContaining(["No receipt for this answer", "12 tokens"]));
    expect(details.some((text) => /\d s$/.test(text ?? ''))).toBe(true);
    expect(transcript().querySelector('[data-metric]')).toBeNull();
    expect((composer() as HTMLTextAreaElement).value).toBe('');
  });

  it('defaults to a ready contributor and says who can read the prompt', async () => {
    const demo = mount();
    await waitFor(() => expect(answerOn().getAttribute('aria-label')).toBe('Answer on Contributors · Qwen 3.5 2B, Ready'));
    expect(document.querySelector('[data-composer-audience]')?.textContent).toBe('Computer can read');
    expect(document.querySelector('[data-composer-selected-model]')?.textContent).toBe('Qwen 3.5 2B');
    expect((await openSheet()).querySelector('[data-sheet-disclosure]')?.textContent).toBe('The answering computer can read your prompt.');
    await closeSheet();
    await send('Pick 3 light comedies.');
    await waitFor(() => expect(within(transcript()).getByText('A synthetic answer to: Pick 3 light comedies.')).toBeTruthy());
    expect(demo.chat.getState().activeThread?.attempts).toMatchObject([{ execution: { placement: 'peer-whole-request' } }]);
    // After the answer, the computer that answered is named by the message box; the model stays in the label and the sheet.
    const trigger = transcript().querySelector('[data-execution-trigger]')?.textContent ?? '';
    const name = /^Answered by (.+) · Qwen 3\.5 2B$/.exec(trigger)?.[1];
    expect(name).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+$/);
    await waitFor(() => expect(answerOn().textContent).toBe(name));
    expect(answerOn().getAttribute('aria-label')).toBe(`Answer on ${name} · Qwen 3.5 2B, Ready`);
    const reader = document.querySelector('[data-composer-audience]');
    expect(reader?.textContent).toBe('Can read messages');
    expect(reader?.getAttribute('aria-label')).toContain(name as string);
  });

  it('reviews a download directly on picking an undownloaded local model: size shows before download', async () => {
    const demo = mount();
    const picker = await openSheet();
    await userEvent.click(within(picker).getByRole('radio', { name: 'This computer' }));
    await userEvent.click(within(picker).getByRole('radio', { name: 'Qwen 3.5 0.8B' }));
    const dialog = document.querySelector('[data-model-dialog]') as HTMLElement;
    await waitFor(() => expect(dialog.hasAttribute('open')).toBe(true));
    await waitFor(() => expect(dialog.querySelector('[data-download-size]')?.textContent).toBe('≈610.35 MiB download'));
    expect(demo.chat.getState().models.find((model) => model.id === 'qwen-0-8b')?.localCached).toBeFalsy();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Download and use' }));
    await waitFor(() => expect(demo.chat.getState().models.find((model) => model.id === 'qwen-0-8b')?.localCached).toBe(true));
  });

  it('switches to Device only in two clicks from Who can read it?', async () => {
    mount();
    const privacyButton = document.querySelector('[data-open-privacy]') as HTMLElement;
    await userEvent.click(privacyButton);
    const dialog = document.querySelector('[data-privacy-dialog]') as HTMLElement;
    await waitFor(() => expect(dialog.hasAttribute('open')).toBe(true));
    await userEvent.click(within(dialog).getByRole('switch', { name: /Device only/ }));
    await waitFor(() => expect(dialog.hasAttribute('open')).toBe(false));
    expect(document.querySelector('[data-composer-audience]')?.textContent).toBe('Runs on this computer');
  });

  it('keeps the chosen model and computer when a new thread starts', async () => {
    mount();
    const picker = await openSheet();
    await userEvent.click(within(picker).getByRole('radio', { name: 'Contributors' }));
    await userEvent.click(within(sheet()).getByRole('radio', { name: 'Gemma 27B' }));
    await waitFor(() => expect(sheet().hasAttribute('open')).toBe(false));
    expect(answerOn().getAttribute('data-composer-model-name')).toBe('Gemma 27B');
    await send('First question');
    await waitFor(() => expect(within(transcript()).getByText('A synthetic answer to: First question')).toBeTruthy());
    await userEvent.click(screen.getByRole('button', { name: 'New thread' }));
    await waitFor(() => expect(within(transcript()).queryByText('A synthetic answer to: First question')).toBeNull());
    expect(answerOn().getAttribute('data-composer-model-name')).toBe('Gemma 27B');
    expect(answerOn().getAttribute('data-composer-model-source')).toBe('Contributors');
  });

  it('shows the starters in the transcript, its one scroll area, never in the composer or the announced log', async () => {
    mount();
    await waitFor(() => expect(document.querySelectorAll('[data-starting-prompt]').length).toBe(3));
    const starters = document.querySelector('[data-starting-prompts]') as HTMLElement;
    expect(starters.closest('[data-chat-transcript]')).not.toBeNull();
    expect(starters.closest('[data-composer-area]')).toBeNull();
    expect(transcript().contains(starters)).toBe(false);
    // The first screen says what this is, above the starters and outside the announced log.
    const intro = document.querySelector('[data-chat-intro]') as HTMLElement;
    expect(intro.textContent).toBe('Chat with open models running on computers in the Reploid network.');
    expect(intro.hidden).toBe(false);
    expect(intro.compareDocumentPosition(starters) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(transcript().contains(intro)).toBe(false);
    await userEvent.click(document.querySelectorAll('[data-starting-prompt]')[0] as HTMLElement);
    expect((composer() as HTMLTextAreaElement).value).toMatch(/^(Suggest|Pick|Recommend) 3 /);
  });

  it('queues a first Send while computers are found, asks nothing, and sends when one arrives', async () => {
    const demo = mount({ searching: true, stored: false });
    await userEvent.type(composer(), 'Explain ocean tides.');
    // Before the press, Send says it will wait for a computer rather than look ready to send now.
    const queue = screen.getByRole('button', { name: 'Send when a computer is found' });
    expect(queue.getAttribute('data-send-mode')).toBe('queue');
    expect(queue.classList.contains('btn-primary')).toBe(false);
    await userEvent.click(queue);
    // Type and send is the whole journey (FIRST-02, docs/critical-user-journeys.md): no sheet asks where this should run.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy());
    expect(sheet().hasAttribute('open')).toBe(false);
    expect(document.querySelector('[data-model-status]')?.textContent).toContain('Finding computers');
    await act(() => demo.contributorsArrive());
    await waitFor(() => expect(within(transcript()).getByText('A synthetic answer to: Explain ocean tides.')).toBeTruthy());
  });

  it('keeps each thread\'s draft when switching between threads', async () => {
    mount();
    await send('Thread one');
    await waitFor(() => expect(within(transcript()).getByText('A synthetic answer to: Thread one')).toBeTruthy());
    await userEvent.click(screen.getByRole('button', { name: 'New thread' }));
    await send('Thread two');
    await waitFor(() => expect(within(transcript()).getByText('A synthetic answer to: Thread two')).toBeTruthy());
    await userEvent.type(composer(), 'Unsent follow-up');
    const list = document.querySelector('[data-thread-list]') as HTMLElement;
    await userEvent.click(within(list).getByRole('button', { name: /^Thread one/ }));
    await waitFor(() => expect((composer() as HTMLTextAreaElement).value).toBe(''));
    expect(list.querySelectorAll('[aria-current="true"]')).toHaveLength(1);
    await userEvent.click(within(list).getByRole('button', { name: /^Thread two/ }));
    await waitFor(() => expect((composer() as HTMLTextAreaElement).value).toBe('Unsent follow-up'));
  });

  it('renames and archives a thread from its menu', async () => {
    mount();
    await send('Plan a trip');
    await waitFor(() => expect(within(transcript()).getByText('A synthetic answer to: Plan a trip')).toBeTruthy());
    const list = document.querySelector('[data-thread-list]') as HTMLElement;
    const menu = list.querySelector('details') as HTMLDetailsElement;
    menu.open = true;
    await userEvent.click(within(menu).getByRole('button', { name: 'Rename' }));
    const dialog = document.querySelector('[data-rename-dialog]') as HTMLElement;
    const name = within(dialog).getByRole('textbox', { name: 'Name' });
    await userEvent.clear(name);
    await userEvent.type(name, 'Lisbon weekend');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(within(list).getByRole('button', { name: /^Lisbon weekend/ })).toBeTruthy());
    (list.querySelector('details') as HTMLDetailsElement).open = true;
    await userEvent.click(within(list).getByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(screen.getByText('No threads yet.')).toBeTruthy());
    await userEvent.click(screen.getByRole('radio', { name: 'Archived' }));
    expect(within(list).getByRole('button', { name: /^Lisbon weekend/ })).toBeTruthy();
  });

  it('puts ready models of every size in the first open group', () => {
    const groups = modelFamilyGroups([
      { value: 'busy-small', title: 'Busy', usageTier: 'demo', readyNow: false },
      { value: 'ready-medium', title: 'Medium', usageTier: 'medium', readyNow: true },
      { value: 'ready-large', title: 'Large', usageTier: 'large', readyNow: true },
      { value: 'off-large', title: 'Offline', usageTier: 'large', readyNow: false },
    ], 'busy-small');
    expect(groups.map(group => [group.id, group.open, group.options.map(option => option.value)])).toEqual([
      ['ready', true, ['ready-medium', 'ready-large']],
      ['family:demo', true, ['busy-small']],
      ['family:large', false, ['off-large']],
    ]);
  });

  it('lists featured models that are not ready in an open group after Ready now, ahead of the size drawers', () => {
    const groups = modelFamilyGroups([
      { value: 'small', title: 'Small', usageTier: 'demo' },
      { value: 'qwen4', title: 'Qwen 4', usageTier: 'large', featured: true, readyNow: true },
      { value: 'inkling', title: 'Inkling', usageTier: 'large', featured: true },
      { value: 'large', title: 'Large', usageTier: 'large' },
    ], null);
    expect(groups.map(group => [group.id, group.folded, group.open, group.options.map(option => option.value)])).toEqual([
      ['ready', false, true, ['qwen4']],
      ['featured', false, true, ['inkling']],
      ['family:demo', true, false, ['small']],
      ['family:large', true, false, ['large']],
    ]);
  });

  it('default-expands the Small, Medium, and Large model drawers while keeping them foldable', () => {
    const groups = modelFamilyGroups([
      { value: 's1', title: 'Small 1', usageTier: 'demo' },
      { value: 'm1', title: 'Medium 1', usageTier: 'medium' },
      { value: 'l1', title: 'Large 1', usageTier: 'large' },
      { value: 'o1', title: 'Other 1', family: 'Experimental' },
    ], 's1');
    expect(groups.map((group) => ({ id: group.id, folded: group.folded, open: group.open }))).toEqual([
      { id: 'family:demo', folded: true, open: true },
      { id: 'family:medium', folded: true, open: true },
      { id: 'family:large', folded: true, open: true },
      { id: 'family:Experimental', folded: true, open: false },
    ]);
  });
});
