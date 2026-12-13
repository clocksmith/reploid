// @vitest-environment happy-dom
// The React Recent jobs page on the host's records model over in-memory storage: the timeline, its facets and
// remembered disclosures, the folded technical tools and the receipt lookup.
// No relay and no real receipts.
import { cleanup, render, screen, within } from '@reploid/poolday-dom/testing';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PooldayRoot } from '@reploid/poolday-ui';
import { createRecordsModel, projectRoomActivity } from '../../apps/poolday/host/decisions/records.js';
import { RecordsPage } from '../../apps/poolday-ui/src/features/records/presentation/RecordsPage';
import type { RecordsServices } from '../../apps/poolday-ui/src/features/records/domain/records';
import { memoryStorage, recordsSeed, RECORDS_ROOM } from '../fixtures/poolday-design/recordFixtures';

afterEach(() => cleanup());

const mount = ({ seeded = false, room = seeded ? RECORDS_ROOM : `unit-records-${Math.random()}`, relay = 'local', storage = memoryStorage(seeded ? recordsSeed : {}), verifyReceipt = vi.fn(async () => ({ ok: true })) } = {}) => {
  const services = createRecordsModel({ storage, getRoomId: () => room, relayMode: () => relay, poll: false, verifyReceipt }) as unknown as RecordsServices;
  render((scope) =>
    PooldayRoot({
      children: RecordsPage({ services }, scope),
    }),
  );
  return { services, storage, verifyReceipt };
};

describe('Recent jobs', () => {
  it('opens an empty timeline on all records and folds the technical tools away', () => {
    const { container } = { container: document.body, ...mount() };
    const ledger = container.querySelector('[data-pool-record-ledger]')!;
    expect(ledger.getAttribute('data-record-facet')).toBe('all');
    const tools = container.querySelector<HTMLDetailsElement>('[data-pool-record-disclosure="technical-tools"]')!;
    expect(tools.open).toBe(false);
    expect(within(tools).getByText('Protocol vBI-1.6')).toBeTruthy();
  });

  it('lists a saved answer, filters by type and remembers what is open per room', async () => {
    const user = userEvent.setup();
    const { storage } = mount({ seeded: true });
    const row = document.querySelector<HTMLDetailsElement>('[data-pool-record-disclosure^="record:receipt:"]')!;
    expect(row.textContent).toContain('verified');
    await user.click(within(row).getByText(/Answer completed/));
    const view = JSON.parse(storage.getItem(`reploid.pool.record-view.v1::${RECORDS_ROOM}`)!);
    expect(Object.values(view.open)).toEqual([true]);
    expect(screen.getByRole('radio', { name: 'Answers (1)' })).toBeTruthy();
    await user.click(screen.getByRole('radio', { name: 'Requests (0)' }));
    expect(document.querySelector('[data-pool-record-ledger]')!.getAttribute('data-record-facet')).toBe('request');
    expect(JSON.parse(storage.getItem(`reploid.pool.record-view.v1::${RECORDS_ROOM}`)!).facet).toBe('request');
    const receipts = document.querySelector('[data-pool-receipt-ledger]')!;
    expect(within(receipts as HTMLElement).getByRole('table', { name: 'Saved answer receipts' }).textContent).toContain('42 tok/s');
  });

  it('looks up a receipt hash and verifies a found one locally', async () => {
    const user = userEvent.setup();
    const { verifyReceipt } = mount({ seeded: true });
    const lookup = screen.getByRole('button', { name: 'Lookup' });
    await user.click(lookup);
    await user.type(screen.getByPlaceholderText('sha256:...'), 'sha256:missing');
    await user.click(lookup);
    expect(document.querySelector('[data-pool-receipt-result]')!.textContent).not.toContain('requesterAcceptance');
    await user.clear(screen.getByPlaceholderText('sha256:...'));
    await user.type(screen.getByPlaceholderText('sha256:...'), recordsSeed[`reploid.receiptLedgerRows.v1::${RECORDS_ROOM}`][0].receiptHash);
    await user.click(lookup);
    expect(document.querySelector('[data-pool-receipt-result]')!.textContent).toContain('requesterAcceptance');
    expect(verifyReceipt).not.toHaveBeenCalled();
  });
});

describe('room activity projection', () => {
  it('projects checking, unavailable and counted room activity', () => {
    expect(projectRoomActivity(null, 'server')).toMatchObject({ state: 'checking' });
    expect(projectRoomActivity({ error: 'offline' }, 'server').text).toContain('offline');
    expect(projectRoomActivity({ relay: 'server', messageCount: 3, peerCount: 2, providerCount: 1, recent: [] }, 'server')).toMatchObject({
      state: 'ready', row: ['server', '3', '2', '1'],
    });
  });
});
