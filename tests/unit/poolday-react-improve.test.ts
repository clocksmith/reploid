// @vitest-environment happy-dom
// The React Changes page (/improve) on a fixture host: what it shows comes from the host's work session and
// evolution owner through the improve controller, and each control calls the command the vanilla page called.
// No task, tool test or training runs.
import { act, cleanup, render, screen, within } from '@reploid/poolday-dom/testing';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PooldayRoot } from '@reploid/poolday-ui';
import { createImproveController } from '../../apps/poolday/host/decisions/improve.js';
import { createImproveHost } from '../fixtures/poolday-design/pageFixtures';
import type { ImproveServices } from '../../apps/poolday-ui/src/features/improve/domain/improve';
import { createImproveServices } from '../../apps/poolday-ui/src/features/improve/infrastructure/hostImprove';
import { ImprovePage } from '../../apps/poolday-ui/src/features/improve/presentation/ImprovePage';

afterEach(() => cleanup());

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

function mount(host: object, server: string | null = null) {
  const services: ImproveServices = createImproveServices({ host, server });
  const view = render((scope) =>
    PooldayRoot({
      children: ImprovePage({ services }, scope),
    }),
  );
  return { services, ...view };
}

describe('Changes page', () => {
  it('shows a new visitor no attempts, no result and no tool changes', async () => {
    const { container } = mount(createImproveHost({ empty: true }));
    await flush();
    expect(container.querySelector('[data-work-history]')).toBeNull();
    expect(container.querySelector('[data-work-output]')).toBeNull();
    expect(container.querySelector('[data-improvement-empty]')).not.toBeNull();
  });

  it('keeps attempts in cards, newest first, and opens one only on selection', async () => {
    const host = createImproveHost();
    const select = vi.spyOn(host.work, 'select');
    const { container } = mount(host);
    await flush();
    const cards = [...container.querySelectorAll('[data-work-history] [data-change-card]')] as HTMLElement[];
    expect(cards.map((card) => within(card).getAllByRole('button')[0].textContent)).toEqual(['Summarize the release notes, naming the new route', 'Summarize the release notes']);
    expect(cards[0].textContent).toContain('failed');
    expect(cards[0].textContent).toContain('The contributor disconnected.');
    expect(container.querySelector('[data-change-inspection]')).toBeNull();
    await userEvent.click(within(cards[0]).getByRole('button', { name: 'Summarize the release notes, naming the new route' }));
    expect(select).toHaveBeenCalledWith('attempt-2');
    const inspection = container.querySelector('[data-change-inspection]') as HTMLElement;
    expect(inspection).toBeTruthy();
    expect(inspection.querySelector('[data-work-result-error]')?.textContent).toBe('The contributor disconnected.');
    // The failed revision is compared with the attempt it revised.
    expect(inspection.querySelector('[data-work-parent-feedback]')?.textContent).toContain('Name the new route.');
    expect(inspection.querySelector('[data-work-parent-output]')?.textContent).toBe('Three fixes and one new route. Nothing needs action.');
    expect(within(inspection).getByText('read_file / failed: Connection closed')).toBeTruthy();
    // A failed attempt has no result to review.
    expect(inspection.querySelector('[data-work-review-actions]')).toBeNull();
  });

  it('starts fresh and only resumes a selected checkpoint through either training button', async () => {
    const user = userEvent.setup();
    let step = 0;
    const candidate = () => ({ manifest: { id: 'my-qwen-adapter', metadata: { checkpointStep: step } } });
    const run = vi.fn(async (input: { consent: boolean; resume: boolean }) => {
      if (!input.consent) throw new Error('Approve training on the selected data first');
      step = input.resume ? step + 1 : 1;
      return candidate();
    });
    const training = { getState: () => ({ phase: 'idle', busy: false }), getCandidate: () => null,
      policy: { maxInputBytes: 256 }, run, connect: async () => {}, peers: () => [{ id: 'peer-a', name: 'Contributor A' }] };
    const { services } = mount({ ...createImproveHost(), training });
    await user.click(screen.getByText('Train a LoRA adapter'));
    act(() => services.chooseSamples(new File(['[{"inputIds":[1],"targetIds":[2],"supervisedTokenCount":1}]'], 'one.json')));
    await flush();
    const resume = () => screen.queryByRole('switch', { name: 'Continue from last checkpoint' });
    expect(resume()).toBeNull();
    const consent = screen.getByRole('switch', { name: 'Allow model preparation and training' });
    expect(consent.getAttribute('aria-checked')).toBe('false');
    await user.click(consent);
    const local = screen.getByRole('button', { name: 'Train on this computer' });
    await user.click(local);
    expect(run.mock.lastCall?.[0]).toMatchObject({ consent: true, peers: [], resume: false, retainCheckpoint: true });
    expect(resume()?.getAttribute('aria-checked')).toBe('false');
    await user.click(resume()!);
    await user.click(local);
    expect(run.mock.lastCall?.[0]).toMatchObject({ consent: true, peers: [], resume: true, retainCheckpoint: true });
    expect(screen.getByText('my-qwen-adapter · step 2')).toBeTruthy();
    expect(resume()?.getAttribute('aria-checked')).toBe('false');
    await user.click(screen.getByText('Train with connected participants'));
    await user.click(screen.getByRole('button', { name: 'Connect training' }));
    await user.click(screen.getByRole('checkbox', { name: 'Contributor A' }));
    const pooled = screen.getByRole('button', { name: 'Train with selected participants' });
    await user.click(pooled);
    expect(run.mock.lastCall?.[0]).toMatchObject({ peers: ['peer-a'], resume: false, retainCheckpoint: true });
    await user.click(resume()!);
    await user.click(consent);
    await user.click(pooled);
    expect(run.mock.lastCall?.[0]).toMatchObject({ consent: false, peers: ['peer-a'], resume: true, retainCheckpoint: true });
    expect(screen.getByText('Approve training on the selected data first')).toBeTruthy();
    expect(screen.getByText('my-qwen-adapter · step 1')).toBeTruthy();
    expect(resume()?.getAttribute('aria-checked')).toBe('false');
    await user.click(consent);
    await user.click(resume()!);
    await user.click(pooled);
    expect(run.mock.lastCall?.[0]).toMatchObject({ consent: true, peers: ['peer-a'], resume: true, retainCheckpoint: true });
    expect(screen.getByText('my-qwen-adapter · step 2')).toBeTruthy();
  });

  it('leaves out pooled training and peer tool offers when the page asks a Node server', async () => {
    const user = userEvent.setup();
    const training = { getState: () => ({ phase: 'idle', busy: false }), getCandidate: () => null,
      policy: { maxInputBytes: 256 }, run: vi.fn(), connect: async () => {}, peers: () => [{ id: 'peer-a', name: 'Contributor A' }] };
    const peerControls = () => ({
      pooled: screen.queryByText('Train with connected participants'),
      receive: document.querySelector('[data-tool-offer-receive]'),
      send: document.querySelector('[data-tool-offer-send]'),
    });
    // A host with a network that offers tool exchange, so every peer control has something to show.
    const peerHost = () => {
      const base = createImproveHost();
      return { ...base, training, evolution: { ...base.evolution, offerLimits: {} },
        swarm: { getState: () => ({ consumer: {}, offers: { accepting: false, peers: [{ id: 'peer-a' }], inbox: [], outbox: [] } }) } };
    };
    const network = mount(peerHost());
    expect(network.services.peerNetwork).toBe(true);
    await user.click(screen.getByText('Train a LoRA adapter'));
    await user.click(screen.getByText('Import a tool'));
    await flush();
    expect(peerControls().pooled).not.toBeNull();
    expect(peerControls().receive).not.toBeNull();
    expect(peerControls().send).not.toBeNull();
    cleanup();

    const { services } = mount(peerHost(), 'http://127.0.0.1:8000');
    expect(services.peerNetwork).toBe(false);
    await user.click(screen.getByText('Train a LoRA adapter'));
    await user.click(screen.getByText('Import a tool'));
    await flush();
    expect(screen.getByRole('button', { name: 'Train on this computer' })).toBeTruthy();
    expect(document.querySelector('[data-tool-offer-file]')).not.toBeNull();
    expect(peerControls()).toEqual({ pooled: null, receive: null, send: null });
  });

  it('reviews a delivered result through the work session', async () => {
    const host = createImproveHost();
    const review = vi.spyOn(host.work, 'review');
    const { container, services } = mount(host);
    await flush();
    act(() => services.select('attempt-1'));
    await flush();
    const inspection = container.querySelector('[data-change-inspection]') as HTMLElement;
    expect(inspection.querySelector('[data-work-answer]')?.textContent).toBe('Three fixes and one new route. Nothing needs action.');
    expect(inspection.querySelector('[data-work-result-criteria]')?.textContent).toContain('Under 40 words, names every change.');
    await userEvent.click(within(inspection).getByRole('button', { name: 'Needs changes' }));
    await flush();
    expect(review).toHaveBeenCalledWith('attempt-1', false);
  });

  it('states a tested candidate and records the person\'s decision', async () => {
    const host = createImproveHost();
    const decide = vi.spyOn(host.evolution, 'decide');
    const { container } = mount(host);
    await flush();
    const candidate = container.querySelector('[data-work-candidate="candidate-1"]') as HTMLElement;
    expect(candidate.textContent).toContain('4/5');
    expect(candidate.textContent).toContain('5/5');
    expect(within(candidate).getByRole('button', { name: 'From task: Summarize the release notes' })).toBeTruthy();
    await userEvent.click(within(candidate).getByRole('button', { name: 'Use this version' }));
    await flush();
    expect(decide).toHaveBeenCalledWith('candidate-1', true);
  });
});

describe('improve controller', () => {
  it('refuses a tool decision while a task runs', async () => {
    const host = createImproveHost();
    (host.work.getState() as { busy: boolean }).busy = true;
    const decide = vi.spyOn(host.evolution, 'decide');
    const controller = createImproveController(host);
    await controller.decide('candidate-1', true);
    expect(decide).not.toHaveBeenCalled();
    controller.dispose();
  });

  it('refuses peer tool offers plainly on a page with no network of its own', async () => {
    const host = createImproveHost();
    const controller = createImproveController({ ...host, swarm: null });
    controller.allowOffers(true);
    expect(controller.getSnapshot().tools?.status).toBe('Peer connection is unavailable');
    await controller.sendOffer('candidate-1');
    expect(controller.getSnapshot().tools?.status).toBe('Peer connection is unavailable');
    controller.dispose();
  });

  it('checks training samples before any run', async () => {
    const run = vi.fn();
    const training = { getState: () => ({ phase: 'idle', busy: false }), subscribe: () => () => undefined, getCandidate: () => null, policy: { maxInputBytes: 64 }, run };
    const controller = createImproveController({ training });
    await controller.trainHere();
    expect(controller.getSnapshot().training?.error).toBeTruthy();
    await controller.chooseSamples(new File(['{"samples": []}'], 'samples.json'));
    expect(controller.getSnapshot().training?.error).toBeTruthy();
    await controller.chooseSamples(new File(['x'.repeat(65)], 'big.json'));
    expect(controller.getSnapshot().training?.error).toBeTruthy();
    await controller.chooseSamples(new File(['[{"inputIds":[1]}]'], 'one.json'));
    expect(controller.getSnapshot().training?.error).toBeFalsy();
    expect(run).not.toHaveBeenCalled();
    controller.dispose();
  });
});
