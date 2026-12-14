/**
 * A service-credit account's numbers, for both places that show one: Computers › Your account and the paired
 * host's Service credits. `row` is a ledger account: { balance, held, available, debtLimit }.
 */
const count = value => value.toLocaleString();

/** What can be spent now, starter credit included; Held only while an unfinished answer holds something. */
export function creditTiles(row) {
  if (!row) return [];
  const held = row.held || 0, available = Number.isSafeInteger(row.available) ? row.available : row.balance - held;
  return [['Available credits', count(Math.max(0, available + (row.debtLimit || 0)))], ...(held ? [['Held', count(held)]] : [])];
}

/** For Details: the balance and the starter credit, only when starter credit makes them differ from the number shown. */
export function creditDetails(row) {
  return row?.debtLimit > 0 ? [['Balance', count(row.balance)], ['Starter credit', count(row.debtLimit)]] : [];
}
