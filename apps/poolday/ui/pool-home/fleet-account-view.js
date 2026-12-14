


/** The account's numbers, as tiles: the balance, what unfinished answers hold (only while something is held), and
 * what can be spent now including starter credit. */
export function fleetBalance(view) {
  const row = view?.credits;
  if (!row) return [];
  const count = value => value.toLocaleString();
  return [['Balance', count(row.balance)], ...(row.held ? [['Held', count(row.held)]] : []), ['Can spend', count(Math.max(0, row.spendable))]];
}

export function fleetStarterText(view) {
  const limit = view?.credits?.debtLimit ?? 0;
  return limit > 0
    ? `Starter credit: your balance may go down to −${limit.toLocaleString()} before you have earned anything. Serving answers for others pays it back.`
    : 'No starter credit: this sign-in is not verified. Serve answers for others to earn credits first, or sign in with Google.';
}
