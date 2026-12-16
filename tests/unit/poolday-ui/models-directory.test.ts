// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@reploid/poolday-dom/testing';
import userEvent from '@testing-library/user-event';
import { createDemoChat } from '../../fixtures/poolday-design/demoChat';
import { createConversation } from '../../../apps/poolday-ui/src/features/chat/infrastructure/conversation';
import { ModelsPage } from '../../../apps/poolday-ui/src/features/models/presentation/ModelsPage';
import { createModelsController } from '../../../apps/poolday/host/decisions/models.js';
import { readAnswerChoice, writeAnswerChoice } from '../../../apps/poolday/ui/pool-home/answer-choice.js';
import { policyForPreset } from '../../../apps/poolday/ui/pool-home/privacy-controls.js';

beforeEach(() => localStorage.clear());
afterEach(() => { cleanup(); localStorage.clear(); });

function directory(demo = createDemoChat(), initialSlug?: string) {
  const onOpenChat = vi.fn();
  const services = {
    ...createModelsController({ chat: demo.chat }, { initialSlug, storage: localStorage, onOpenChat }),
    copyLink: async () => true,
    hrefForModel: (id: string | null) => id ? `/models/${id}` : '/models',
  };
  const { container } = render(scope => {
    scope.onCleanup(services.dispose);
    return ModelsPage({ services }, scope);
  });
  const ask = (id: string) => container.querySelector<HTMLButtonElement>(`[data-model-ask="${id}"]`);
  return { demo, container, services, onOpenChat, ask };
}

describe('model directory shortcuts', () => {
  it('keeps page links separate from Chat and refreshes readiness without resetting focus or disclosures', async () => {
    const { demo, container, ask } = directory(createDemoChat({ searching: true }));
    const details = container.querySelector<HTMLDetailsElement>('[data-models-details]')!;
    const requests = container.querySelector<HTMLDetailsElement>('[data-model-requests-section]')!;
    expect(details.open).toBe(false);
    expect(requests.open).toBe(false);
    expect(container.querySelector('[data-model-ask]')).toBeNull();
    details.open = true;
    requests.open = true;
    const link = container.querySelector<HTMLAnchorElement>('[data-model-directory-row="qwen-0-8b"]')!;
    link.focus();
    demo.contributorsArrive();
    expect(document.activeElement).toBe(link);
    expect(link.getAttribute('href')).toBe('/models/qwen-0-8b');
    expect(ask('qwen-0-8b')).toBeNull();
    const action = ask('gemma-27b')!;
    expect(action.closest('a')).toBeNull();
    expect(action.closest('[data-models-catalog-section]')).toBeTruthy();
    action.focus();
    demo.chat.select(null);
    expect(document.activeElement).toBe(action);
    expect(details.open && requests.open).toBe(true);
  });

  it('a click opens the requested model in a new draft while keeping the prior conversation and both drafts', async () => {
    const demo = createDemoChat({ threads: 1, stored: false });
    demo.chat.select('seed-0');
    demo.chat.saveDraft('seed-0', { text: 'My follow-up', files: [] });
    demo.chat.saveDraft(null, { text: 'New question', files: [] });
    const { ask, onOpenChat } = directory(demo);
    await userEvent.click(ask('qwen-2b')!);
    await waitFor(() => expect(onOpenChat).toHaveBeenCalledOnce());
    const port = createConversation({ host: { chat: demo.chat } });
    try {
      expect(port.getSnapshot()).toMatchObject({
        selectedId: null, hasMessages: false,
        composer: { draft: 'New question', chip: { selectionId: 'qwen-2b' }, route: { destination: 'contributors' } },
      });
      expect(demo.chat.getDraft('seed-0')?.text).toBe('My follow-up');
      expect(demo.chat.getState().threads).toHaveLength(1);
      expect(demo.chat.getState().threads[0]?.model.id).toBe('gemma-27b');
    } finally { port.dispose(); }
  });

  it.each(['device', 'named'])('retains a saved %s restriction even when another computer offers the model', async (route) => {
    const demo = createDemoChat();
    const privacy = route === 'named' ? policyForPreset('own-devices', null, ['desktop']) : null;
    writeAnswerChoice(localStorage, demo.chat.getState().models[0], route, true, privacy);
    const { ask, onOpenChat } = directory(demo, 'gemma-27b');
    await userEvent.click(ask('gemma-27b')!);
    expect(onOpenChat).toHaveBeenCalledOnce();
    expect(readAnswerChoice(localStorage)).toMatchObject({ selectionId: 'gemma-27b', picked: true, route });
    const port = createConversation({ host: { chat: demo.chat } });
    try {
      expect(port.getSnapshot().composer.chip.selectionId).toBe('gemma-27b');
      expect(port.getSnapshot().composer.route.destination).toBe(route);
    } finally { port.dispose(); }
  });

  it('keeps vote controls on an unavailable model and puts evidence inside the technical disclosure', async () => {
    const { ask, container, services } = directory(createDemoChat(), 'qwen-0-8b');
    expect(ask('qwen-0-8b')).toBeNull();
    const facts = container.querySelector<HTMLDetailsElement>('[data-model-detail] details')!;
    const entry = services.getSnapshot().selected!;
    expect(facts.open).toBe(false);
    expect(facts.textContent).toContain(entry.qualityEvidence);
    expect(facts.textContent).toContain(entry.identity);
    await userEvent.click(container.querySelector<HTMLButtonElement>('[data-model-vote]')!);
    expect(services.getSnapshot().selected?.voted).toBe(true);
  });

  it('preserves the request form during discovery and keeps saved local requests editable by vote or removal', async () => {
    const { demo, container, services } = directory(createDemoChat({ searching: true }));
    const requests = container.querySelector<HTMLDetailsElement>('[data-model-requests-section]')!;
    requests.open = true;
    const input = (key: string) => requests.querySelector<HTMLInputElement>(`[data-model-request-${key}]`)!;
    await userEvent.type(input('url'), 'https://huggingface.co/Example/Writer');
    await userEvent.type(input('task'), 'Review a draft');
    demo.contributorsArrive();
    expect(input('task').value).toBe('Review a draft');
    await userEvent.click(input('submit'));
    expect(input('url').value).toBe('');
    expect(services.getSnapshot().requests[0]).toMatchObject({ repo: 'Example/Writer', voted: true, sharedDemand: false });
    const vote = input('vote');
    await userEvent.click(vote);
    expect(input('vote')).toBe(vote);
    expect(vote.getAttribute('aria-pressed')).toBe('false');
    await userEvent.click(input('remove'));
    expect(services.getSnapshot().requests).toEqual([]);
  });
});
