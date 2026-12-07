// @vitest-environment happy-dom
import { cleanup, render } from '@reploid/poolday-dom/testing';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PooldayRoot } from '@reploid/poolday-ui';
import {
  buildPeerDisclosurePayload,
  createPolicyComparisonEngine,
  splitPolicyPassages,
} from '../../../apps/poolday-ui/src/features/examples/domain/policyCompare';
import { createPolicyCompare } from '../../../apps/poolday-ui/src/features/examples/presentation/sections/ExamplesPolicyCompare';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('on-device two-version policy QA engine & viewer', () => {
  it('splits passages with exact UTF-16 slice offsets and detects agreement, disagreement, and abstention', async () => {
    const sample = 'Billing Policy.\nCancel within 14 days for a refund.\nSupport is 9-5.';
    const passages = splitPolicyPassages(sample, 'v1');
    expect(passages.length).toBe(3);
    for (const p of passages) expect(sample.slice(p.start, p.end)).toBe(p.text);

    const engine = createPolicyComparisonEngine();
    const disagree = await engine.compare({
      v1Text: 'You may cancel within 14 days of purchase.',
      v2Text: 'You may cancel within 30 days of purchase.',
      question: 'What is the cancellation deadline?',
    });
    expect(disagree.status).toBe('disagree');
    expect(disagree.citations.length).toBe(2);

    const agree = await engine.compare({
      v1Text: 'Audit logs are retained for 90 days.',
      v2Text: 'We retain audit logs for 90 days.',
      question: 'How long are audit logs retained?',
    });
    expect(agree.status).toBe('agree');

    const abstain = await engine.compare({
      v1Text: 'Cancellation requests use the portal.',
      v2Text: 'Support operates Monday through Friday.',
      question: 'What is the cancellation deadline?',
    });
    expect(abstain.status).toBe('abstain');
    expect(abstain.abstained).toBe(true);
    expect(abstain.citations).toEqual([]);

    const payload = buildPeerDisclosurePayload({
      peerLabel: 'Suby',
      question: disagree.question,
      citations: disagree.citations,
    });
    expect(payload.byteLength).toBe(new TextEncoder().encode(payload.text).byteLength);
    expect(payload.text).toContain('14 days');
    expect(payload.text).toContain('30 days');
  });

  it('highlights clicked citations, shows abstention cleanly, and requires pre-send peer consent', async () => {
    render((scope) => PooldayRoot({ children: createPolicyCompare(scope).element }, scope));

    const submit = document.querySelector('[data-policy-submit]') as HTMLButtonElement;
    await userEvent.click(submit);

    expect(document.querySelector('[data-policy-status]')?.getAttribute('data-policy-status')).toBe('disagree');
    const v1CiteBtn = document.querySelector('[data-policy-cite="v1:p3"]') as HTMLButtonElement;
    const v2CiteBtn = document.querySelector('[data-policy-cite="v2:p3"]') as HTMLButtonElement;
    expect(v1CiteBtn).toBeTruthy();
    expect(v2CiteBtn).toBeTruthy();

    const scrollMock = vi.fn();
    const v2Mark = document.querySelector('[data-policy-passage-id="v2:p3"]') as HTMLElement;
    v2Mark.scrollIntoView = scrollMock;

    await userEvent.click(v2CiteBtn);
    expect(document.querySelector('[data-policy-passage-id="v2:p3"]')?.getAttribute('aria-current')).toBe('true');
    expect(document.querySelector('[data-policy-passage-id="v1:p3"]')?.getAttribute('aria-current')).toBeNull();
    expect(scrollMock).toHaveBeenCalledWith({ block: 'center' });

    await userEvent.click(document.querySelector('[data-policy-preset="deadline-abstention"]') as HTMLButtonElement);
    await userEvent.click(document.querySelector('[data-policy-submit]') as HTMLButtonElement);
    expect(document.querySelector('[data-policy-status]')?.getAttribute('data-policy-status')).toBe('abstain');
    expect(document.querySelector('[data-policy-abstain]')).toBeTruthy();

    await userEvent.click(document.querySelector('[data-policy-peer-toggle]') as HTMLElement);
    const disclosure = document.querySelector('[data-policy-peer-disclosure]') as HTMLElement;
    expect(disclosure).toBeTruthy();
    expect(disclosure.textContent).toContain('What is the cancellation deadline?');
    const sendBtn = document.querySelector('[data-policy-peer-send]') as HTMLButtonElement;
    expect(sendBtn.disabled).toBe(true);

    await userEvent.click(document.querySelector('[data-policy-peer-confirm]') as HTMLElement);
    expect((document.querySelector('[data-policy-peer-send]') as HTMLButtonElement).disabled).toBe(false);
  });
});
