import { createSlot, keyedList, setChildren, type Child, type Scope } from '@reploid/poolday-dom';
import {
  List,
  ListItem,
  Row,
  Section,
  Stack,
  Text,
  createButton,
  createDisclosure,
  createField,
  createListItem,
  createStatusLine,
  createText,
  type ControlHandle,
} from '@reploid/poolday-ui';
import { settingsStrings as t } from '../../../../l10n/settings';
import type { CreditAccountPort, CreditAccountView, SettingCopy } from '../../domain/services';

const message = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

function createLocalSignIn(scope: Scope, port: CreditAccountPort, onError: (text: string) => void): HTMLDivElement {
  let name = '';
  const root = createSlot();
  const signedInText = createText(scope, { variant: 'small', muted: true, data: { 'data-earning-local-signed-in': true }, children: '' });
  const nameField = createField({ label: t.name, value: name, onChange: (next) => { name = next; sync(); }, autoComplete: 'username', required: true, data: { 'data-earning-local-subject': true } });
  const submitBtn = createButton({ label: t.signIn, onPress: () => void port.useSubject(name).catch((cause: unknown) => onError(message(cause))), data: { 'data-earning-local-submit': true } });
  const formStack = Stack({ gap: 'xs', data: { 'data-earning-local-form': true }, children: [Text({ variant: 'small', muted: true, children: t.localSignInNote }), nameField.element, Row({ children: submitBtn.element })] });

  const sync = (): void => {
    const signedIn = port.localSignedIn.getState();
    if (signedIn) { signedInText.update({ variant: 'small', muted: true, data: { 'data-earning-local-signed-in': true }, children: signedIn }); setChildren(root, signedInText.element); }
    else { nameField.update({ label: t.name, value: name, onChange: (next) => { name = next; sync(); }, autoComplete: 'username', required: true, data: { 'data-earning-local-subject': true } }); setChildren(root, formStack); }
  };
  scope.subscribe(port.localSignedIn.subscribe, sync);
  sync();
  return root;
}

function createEmailForm(scope: Scope, port: CreditAccountPort, onStatus: (text: string) => void) {
  let email = '';
  const emailField = createField({ type: 'email', label: t.email, value: email, onChange: (next) => { email = next; }, autoComplete: 'email', required: true, data: { 'data-account-sign-in-email': true } });
  const sendBtn = createButton({ label: t.sendLink, data: { 'data-account-sign-in-send': true } });
  const formStack = Stack({ gap: 'xs', data: { 'data-account-sign-in-form': true }, children: [emailField.element, Row({ children: sendBtn.element })] });
  const formSlot = createSlot();

  const update = (formShown: boolean, sendDisabled: boolean): void => {
    if (!formShown) { setChildren(formSlot); return; }
    emailField.update({ type: 'email', label: t.email, value: email, onChange: (next) => { email = next; }, autoComplete: 'email', required: true, data: { 'data-account-sign-in-email': true } });
    sendBtn.update({ label: t.sendLink, onPress: sendDisabled ? undefined : () => void port.requestLink(email).catch((c: unknown) => { if (!scope.disposed) onStatus(message(c)); }), data: { 'data-account-sign-in-send': true } });
    setChildren(formSlot, formStack);
  };
  return { element: formSlot, update };
}

/** Sign-in through a one-time link sent to the person's email; the address goes to Supabase, which sends it. */
function createEmailSignIn(scope: Scope, port: CreditAccountPort): HTMLDivElement {
  let status: string | null = null;
  const summaryText = createText(scope, { variant: 'small', muted: true, data: { 'data-account-sign-in-summary': true }, children: '' });
  const form = createEmailForm(scope, port, (next) => { status = next; sync(); });
  const signOutRow = Row({ data: { 'data-account-signed-in': true }, children: createButton({ variant: 'quiet', label: t.signOut, onPress: () => void port.signOut().catch((c: unknown) => { status = message(c); if (!scope.disposed) sync(); }), data: { 'data-account-sign-out': true } }).element });
  const signOutSlot = createSlot();
  const statusLine = createStatusLine({ data: { 'data-account-sign-in-status': true }, children: '' });

  const sync = (): void => {
    const view = port.signIn.getState();
    summaryText.update({ variant: 'small', muted: true, data: { 'data-account-sign-in-summary': true }, children: view.summary });
    form.update(view.formShown, view.sendDisabled);
    setChildren(signOutSlot, view.signedIn ? signOutRow : null);
    statusLine.update({ data: { 'data-account-sign-in-status': true }, children: status ?? view.message });
  };
  scope.subscribe(port.signIn.subscribe, sync);
  sync();
  return Stack({ gap: 'sm', data: { 'data-account-sign-in': true }, children: [Text({ variant: 'subheading', as: 'h3', children: t.account }), summaryText.element, form.element, signOutSlot, statusLine.element] });
}

function createReadyHandles(scope: Scope, port: CreditAccountPort, setting: SettingCopy, onLimit: (v: string) => void, onSaveLimit: () => void, report: (w: Promise<unknown>) => void) {
  const topUpsRow = Row({ data: { 'data-earning-top-ups': true } });
  const topUpsList = keyedList(topUpsRow, (topUp: CreditAccountView['topUps'][number]) => topUp.id, (initialTopUp) => {
    let current = initialTopUp;
    const btn = createButton({ label: initialTopUp.label, onPress: () => report(port.topUp(current.id)), data: { 'data-earning-top-up': initialTopUp.id } });
    return { element: btn.element, update(next) { current = next; btn.update({ label: next.label, onPress: () => report(port.topUp(current.id)), data: { 'data-earning-top-up': next.id } }); } };
  });
  scope.onCleanup(() => topUpsList.dispose());

  const journalListEl = List({ data: { 'data-earning-journal': true }, children: null });
  const journalEmptySlot = createSlot();
  const journalItemsSlot = createSlot();
  const journalKeyed = keyedList(journalItemsSlot, (entry: CreditAccountView['journal'][number]) => entry.id, (initialEntry) => {
    const item = createListItem({ title: initialEntry.text, data: { 'data-earning-entry': initialEntry.type } });
    return { element: item.element, update: (entry) => item.update({ title: entry.text, data: { 'data-earning-entry': entry.type } }) };
  });
  scope.onCleanup(() => journalKeyed.dispose());
  setChildren(journalListEl, journalEmptySlot, journalItemsSlot);

  return {
    balanceLine: createStatusLine({ muted: false, data: { 'data-earning-balance': true }, children: '' }),
    topUpsRow, topUpsList, topUpsSlot: createSlot(),
    checkoutText: createText(scope, { variant: 'small', muted: true, data: { 'data-earning-checkout': true }, children: '' }), checkoutSlot: createSlot(),
    limitField: createField({ type: 'number', label: setting.label, help: setting.help, min: 1, value: '', onChange: onLimit, data: { 'data-earning-limit': true } }),
    saveLimitBtn: createButton({ label: t.saveLimit, disabled: true, onPress: onSaveLimit, data: { 'data-earning-limit-save': true } }),
    quoteText: createText(scope, { variant: 'small', muted: true, data: { 'data-earning-quote': true }, children: '' }), quoteSlot: createSlot(),
    journalEmpty: ListItem({ title: t.noActivity }), journalEmptySlot, journalKeyed,
    activityDisclosure: createDisclosure({ quiet: true, summary: t.recentActivity, data: { 'data-earning-activity': true }, children: journalListEl }),
    signOutRow: port.local ? Row({ children: createButton({ variant: 'quiet', label: t.signOut, onPress: () => report(port.accountSignOut()), data: { 'data-earning-sign-out': true } }).element }) : null,
  };
}

function syncReadyHandles(
  h: ReturnType<typeof createReadyHandles>,
  account: CreditAccountView,
  setting: SettingCopy,
  limit: string | null,
  onLimit: (v: string) => void,
  onSaveLimit: () => void,
): void {
  h.balanceLine.update({ muted: false, data: { 'data-earning-balance': true }, children: account.balance });
  if (account.topUps.length > 0) { h.topUpsList.update(account.topUps); setChildren(h.topUpsSlot, h.topUpsRow); }
  else { h.topUpsList.update([]); setChildren(h.topUpsSlot); }
  if (account.checkout) { h.checkoutText.update({ variant: 'small', muted: true, data: { 'data-earning-checkout': true }, children: account.checkout }); setChildren(h.checkoutSlot, h.checkoutText.element); }
  else setChildren(h.checkoutSlot);
  const storedLimit = account.spendingLimit === null ? '' : String(account.spendingLimit);
  h.limitField.update({ type: 'number', label: setting.label, help: setting.help, min: 1, value: limit ?? storedLimit, onChange: onLimit, data: { 'data-earning-limit': true } });
  h.saveLimitBtn.update({ label: t.saveLimit, disabled: limit === null || limit.trim() === storedLimit, onPress: onSaveLimit, data: { 'data-earning-limit-save': true } });
  if (account.quote !== '') { h.quoteText.update({ variant: 'small', muted: true, data: { 'data-earning-quote': true }, children: account.quote }); setChildren(h.quoteSlot, h.quoteText.element); }
  else setChildren(h.quoteSlot);
  if (account.journal.length === 0) { h.journalKeyed.update([]); setChildren(h.journalEmptySlot, h.journalEmpty); }
  else { setChildren(h.journalEmptySlot); h.journalKeyed.update(account.journal); }
}

function createReadyAccountBlock(scope: Scope, port: CreditAccountPort, initialSetting: SettingCopy, onStatus: (text: string) => void) {
  let setting = initialSetting;
  let limit: string | null = null;
  const report = (work: Promise<unknown>): void => { void work.catch((cause: unknown) => onStatus(message(cause))); };
  const onLimit = (next: string) => { limit = next; sync(port.account.getState(), setting); };
  const onSaveLimit = () => {
    try { port.setSpendingLimit(limit ?? ''); limit = null; onStatus(''); }
    catch (error) { onStatus(message(error)); }
  };
  const h = createReadyHandles(scope, port, setting, onLimit, onSaveLimit, report);
  const sync = (account: CreditAccountView, nextSetting: SettingCopy): void => {
    setting = nextSetting;
    syncReadyHandles(h, account, nextSetting, limit, onLimit, onSaveLimit);
  };
  const element = Stack({ gap: 'sm', data: { 'data-earning-ready': true }, children: [h.balanceLine.element, h.topUpsSlot, h.checkoutSlot, h.limitField.element, Row({ children: h.saveLimitBtn.element }), h.quoteSlot, h.activityDisclosure.element, h.signOutRow] });
  return { element, update: sync };
}

function createCreditAccount(scope: Scope, port: CreditAccountPort, initialSetting: SettingCopy): ControlHandle<HTMLElement, SettingCopy> {
  let setting = initialSetting;
  let status = '';
  const readySlot = createSlot();
  const statusLine = createStatusLine({ data: { 'data-earning-status': true }, children: '' });
  const readyBlock = createReadyAccountBlock(scope, port, setting, (next) => { status = next; sync(); });
  let readyShown = false;
  const signInChild: Child = port.local ? createLocalSignIn(scope, port, (text) => { status = text; sync(); }) : createEmailSignIn(scope, port);

  const sync = (): void => {
    const account = port.account.getState();
    if (account.ready) { readyBlock.update(account, setting); if (!readyShown) { readyShown = true; setChildren(readySlot, readyBlock.element); } }
    else if (readyShown) { readyShown = false; setChildren(readySlot); }
    statusLine.update({ data: { 'data-earning-status': true }, children: status || account.status });
  };

  scope.subscribe(port.account.subscribe, sync);
  sync();
  const element = Section({ title: t.credits, data: { 'data-earning-account': true }, children: [List({ children: [Stack({ gap: 'sm', data: { 'data-earning-sign-in': true }, children: signInChild }), readySlot] }), statusLine.element] });
  return { element, update(nextSetting) { setting = nextSetting; sync(); } };
}

export type CreditsSectionProps = { readonly account: Promise<CreditAccountPort | null>; readonly setting: SettingCopy };

/** Credits appear only when the page's server publishes an earning service (host/credits/browser.js). */
export function createCreditsSection(scope: Scope, initialProps: CreditsSectionProps): ControlHandle<HTMLDivElement, CreditsSectionProps> {
  const rootSlot = createSlot();
  let props = initialProps;
  let port: CreditAccountPort | null = null;
  let failure = '';
  let accountEntry: { scope: Scope; handle: ControlHandle<HTMLElement, SettingCopy> } | null = null;
  let resolveToken = 0;

  const disposeAccount = (): void => { accountEntry?.scope.dispose(); accountEntry = null; setChildren(rootSlot); };
  scope.onCleanup(() => { resolveToken += 1; disposeAccount(); });

  const renderState = (): void => {
    if (!port) {
      disposeAccount();
      setChildren(rootSlot, failure ? createStatusLine({ data: { 'data-earning-status': true }, children: failure }).element : null);
      return;
    }
    if (!accountEntry) { const s = scope.child(); accountEntry = { scope: s, handle: createCreditAccount(s, port, props.setting) }; setChildren(rootSlot, accountEntry.handle.element); }
    else accountEntry.handle.update(props.setting);
  };

  const watchAccount = (promise: Promise<CreditAccountPort | null>): void => {
    const token = ++resolveToken;
    port = null; failure = ''; renderState();
    promise.then(
      (opened) => { if (!scope.disposed && token === resolveToken) { port = opened; renderState(); } },
      (cause: unknown) => { if (!scope.disposed && token === resolveToken) { failure = message(cause); renderState(); } },
    );
  };
  watchAccount(initialProps.account);
  return { element: rootSlot, update(next) { const changed = next.account !== props.account; props = next; if (changed) watchAccount(next.account); else renderState(); } };
}

/** Credits section resolving the optional server credit account port. */
export function CreditsSection(props: CreditsSectionProps, scope: Scope): HTMLDivElement {
  return createCreditsSection(scope, props).element;
}
