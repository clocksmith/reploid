import { createSlot, keyedList, setChildren, type DomChild, type Scope } from '@reploid/poolday-dom';
import {
  EmptyState,
  Facts,
  List,
  Row,
  Section,
  Stack,
  Text,
  Button,
  createButton,
  createDetailSheet,
  createDisclosure,
  createFacts,
  createField,
  createList,
  createListItem,
  createNotice,
  createScopedSlot,
  createStats,
  createStatusLine,
  createText,
  errorMessage,
  type ControlHandle,
} from '@reploid/poolday-ui';
import { computers as t } from '../../../l10n/computers';
import type { ComputersServices, ComputersView, GuestInvite, PrivateComputersView } from '../domain/services';
import { createConnectionDiagnostics } from './ConnectionDiagnostics';
import { ActivityList } from './FleetAccount';

const quietPrivate = (work: () => Promise<unknown>) => () =>
  void work().catch(() => { /* Command error is projected into view.error by hostComputers. */ });

type OwnerPairingView = NonNullable<ComputersView['ownerPairing']>;
type OwnerPairingProps = { readonly view: OwnerPairingView; readonly services: ComputersServices; readonly onAsk?: () => void; readonly pairingOpen?: boolean };
type OwnerFields = { readonly hostParticipantId: string; readonly code: string; readonly hostLabel: string; readonly roomId: string };
type OwnerState = { open: boolean; manualOpen: boolean; link: string; fields: OwnerFields; status: string };

function createOwnerFormHandles(
  state: OwnerState,
  onLink: (v: string) => void,
  onConnect: () => void,
  setField: (name: keyof OwnerFields) => (v: string) => void,
  onManualToggle: (next: boolean) => void,
) {
  const linkField = createField({ type: 'url', label: t.owner.link, placeholder: t.owner.linkPlaceholder, autoComplete: 'off', value: state.link, onChange: onLink, data: { 'data-owner-pairing-link-field': true } });
  const connectBtn = createButton({ variant: 'primary', label: t.owner.connect, onPress: onConnect, data: { 'data-owner-pairing-connect': true } });
  const statusLine = createStatusLine({ data: { 'data-owner-pairing-status': true }, children: '' });
  const hostIdField = createField({ label: t.owner.hostId, placeholder: 'peer:…', autoComplete: 'off', spellCheck: false, value: state.fields.hostParticipantId, onChange: setField('hostParticipantId') });
  const codeField = createField({ label: t.owner.code, autoComplete: 'off', spellCheck: false, value: state.fields.code, onChange: setField('code') });
  const nameField = createField({ label: t.owner.name, placeholder: t.owner.namePlaceholder, autoComplete: 'off', value: state.fields.hostLabel, onChange: setField('hostLabel') });
  const roomField = createField({ label: t.owner.room, placeholder: 'reploid-swarm-…', autoComplete: 'off', spellCheck: false, value: state.fields.roomId, onChange: setField('roomId') });
  const manualChildren: DomChild[] = [hostIdField.element, codeField.element, nameField.element, roomField.element];
  const manualDisclosure = createDisclosure({ quiet: true, summary: t.owner.manual, open: state.manualOpen, onToggle: onManualToggle, data: { 'data-pairing-manual': true }, children: manualChildren });
  const unpairedBody = Stack({
    gap: 'md',
    children: [
      Stack({
        gap: 'xs',
        data: { 'data-owner-pairing-steps': true },
        children: [
          Row({ gap: 'sm', children: [
            Text({ variant: 'small', children: t.owner.install }),
            Button({ label: t.owner.getReploid, href: t.owner.getReploidUrl, external: true, data: { 'data-get-reploid': true } }),
          ] }),
          Text({ variant: 'small', children: t.owner.scan }),
        ],
      }),
      Stack({ gap: 'sm', data: { 'data-owner-pairing-form': true }, children: [linkField.element, Row({ gap: 'md', children: [connectBtn.element, statusLine.element] }), manualDisclosure.element] }),
    ],
  });
  return { linkField, connectBtn, statusLine, hostIdField, codeField, nameField, roomField, manualChildren, manualDisclosure, unpairedBody };
}

function syncOwnerFormHandles(
  h: ReturnType<typeof createOwnerFormHandles>,
  view: OwnerPairingView,
  state: OwnerState,
  onLink: (v: string) => void,
  onConnect: () => void,
  setField: (name: keyof OwnerFields) => (v: string) => void,
  onManualToggle: (next: boolean) => void,
): void {
  h.linkField.update({ type: 'url', label: t.owner.link, placeholder: t.owner.linkPlaceholder, autoComplete: 'off', value: state.link, onChange: onLink, data: { 'data-owner-pairing-link-field': true } });
  h.connectBtn.update({ variant: 'primary', label: t.owner.connect, onPress: view.busy ? undefined : onConnect, data: { 'data-owner-pairing-connect': true } });
  h.statusLine.update({ data: { 'data-owner-pairing-status': true }, children: view.error || state.status });
  h.hostIdField.update({ label: t.owner.hostId, placeholder: 'peer:…', autoComplete: 'off', spellCheck: false, value: state.fields.hostParticipantId, onChange: setField('hostParticipantId') });
  h.codeField.update({ label: t.owner.code, autoComplete: 'off', spellCheck: false, value: state.fields.code, onChange: setField('code') });
  h.nameField.update({ label: t.owner.name, placeholder: t.owner.namePlaceholder, autoComplete: 'off', value: state.fields.hostLabel, onChange: setField('hostLabel') });
  h.roomField.update({ label: t.owner.room, placeholder: 'reploid-swarm-…', autoComplete: 'off', spellCheck: false, value: state.fields.roomId, onChange: setField('roomId') });
  h.manualDisclosure.update({ quiet: true, summary: t.owner.manual, open: state.manualOpen, onToggle: onManualToggle, data: { 'data-pairing-manual': true }, children: h.manualChildren });
}

function submitOwnerPairing(
  scope: Scope,
  services: ComputersServices,
  state: OwnerState,
  sync: () => void,
): void {
  let target = state.fields;
  if (state.link.trim()) {
    const parsed = services.owner.parseLink(state.link.trim());
    if (!parsed) { state.status = t.owner.invalidLink; sync(); return; }
    target = { hostParticipantId: parsed.hostParticipantId, code: parsed.code, hostLabel: parsed.hostLabel || '', roomId: parsed.roomId || '' };
  }
  const hostParticipantId = target.hostParticipantId.trim(), code = target.code.trim();
  const hostLabel = target.hostLabel.trim(), roomId = target.roomId.trim();
  if (!hostParticipantId || !code) { state.manualOpen = true; state.status = t.owner.missing; sync(); return; }
  state.status = t.owner.approve; sync();
  services.owner.pair({ hostParticipantId, code, ...(hostLabel ? { hostLabel } : {}), ...(roomId ? { roomId } : {}) }).then(
    (result) => {
      if (scope.disposed) return;
      state.fields = { ...state.fields, code: '' }; state.link = ''; state.manualOpen = false;
      state.status = t.owner.paired(result.hostLabel); sync();
    },
    (cause: unknown) => { if (!scope.disposed) { state.status = errorMessage(cause) || t.owner.failed; sync(); } },
  );
}

function createOwnerPairing(scope: Scope, initial: OwnerPairingProps): ControlHandle<HTMLDivElement, OwnerPairingProps> {
  let props = initial;
  const state: OwnerState = { open: Boolean(initial.pairingOpen), manualOpen: false, link: '', fields: { hostParticipantId: '', code: '', hostLabel: '', roomId: '' }, status: '' };
  const rootSlot = createSlot();
  let diag: { scope: Scope; handle: ReturnType<typeof createConnectionDiagnostics>; key: string } | null = null;
  const diagSlot = createSlot();
  let wasPaired: boolean | null = null;

  // After pairing, the first thing offered is a real question for the new computer, not a test message.
  const pairedLine = createText(scope, { variant: 'small', data: { 'data-owner-paired-line': true }, children: '' });
  const askBtn = createButton({ variant: 'primary', label: t.owner.ask, onPress: () => props.onAsk?.(), data: { 'data-owner-paired-ask': true } });
  const askSlot = createSlot();
  const pairedBody: DomChild[] = [
    Row({ gap: 'md', children: [pairedLine.element, askSlot] }),
    diagSlot,
    createButton({ variant: 'quiet', label: t.owner.forget, onPress: () => { props.services.owner.unpair(); state.status = t.owner.forgotten; sync(); }, data: { 'data-owner-pairing-unpair': true } }).element,
  ];
  const pairedSheet = createDetailSheet(scope, { title: t.yours.title, status: '', closeLabel: t.close, data: { 'data-owner-pairing': true }, children: pairedBody });

  const onLink = (value: string): void => {
    state.link = value;
    const trimmed = value.trim();
    if (trimmed) {
      const target = props.services.owner.parseLink(trimmed);
      if (target) { state.fields = { hostParticipantId: target.hostParticipantId, code: target.code, hostLabel: target.hostLabel || '', roomId: target.roomId || '' }; state.open = true; state.status = ''; }
      else state.fields = { hostParticipantId: '', code: '', hostLabel: '', roomId: '' };
    }
    sync();
  };
  const setField = (name: keyof OwnerFields) => (v: string) => { state.fields = { ...state.fields, [name]: v }; sync(); };
  const onConnect = () => submitOwnerPairing(scope, props.services, state, sync);
  const form = createOwnerFormHandles(state, onLink, onConnect, setField, (next) => { state.manualOpen = next; sync(); });
  const unpairedDisclosure = createDisclosure({ quiet: true, summary: t.owner.title, open: state.open, onToggle: (next) => { state.open = next; sync(); }, data: { 'data-owner-pairing': true }, children: form.unpairedBody });

  const disposeDiag = (): void => { diag?.scope.dispose(); diag = null; setChildren(diagSlot); };
  scope.onCleanup(disposeDiag);

  const sync = (): void => {
    const { view, services } = props;
    if (view.paired) {
      const nextKey = view.hostLabel || 'paired';
      if (!diag || diag.key !== nextKey) { disposeDiag(); const s = scope.child(); diag = { key: nextKey, scope: s, handle: createConnectionDiagnostics(s, { owner: services.owner, online: view.online === true }) }; setChildren(diagSlot, diag.handle.element); }
      else diag.handle.update({ owner: services.owner, online: view.online === true });
      pairedLine.update({ variant: 'small', data: { 'data-owner-paired-line': true }, children: t.owner.paired(view.hostLabel || t.pairingLink.yourDesktop) });
      setChildren(askSlot, props.onAsk ? askBtn.element : null);
      pairedSheet.update({ title: view.hostLabel || t.yours.title, status: view.status, closeLabel: t.close, data: { 'data-owner-pairing': true }, children: pairedBody });
      if (wasPaired !== true) { wasPaired = true; setChildren(rootSlot, pairedSheet.element); }
      return;
    }
    disposeDiag();
    if (wasPaired !== false) { wasPaired = false; setChildren(rootSlot, unpairedDisclosure.element); }
    syncOwnerFormHandles(form, view, state, onLink, onConnect, setField, (next) => { state.manualOpen = next; sync(); });
    unpairedDisclosure.update({ quiet: true, summary: t.owner.title, status: view.busy ? view.status : undefined, open: state.open, onToggle: (next) => { state.open = next; sync(); }, data: { 'data-owner-pairing': true }, children: form.unpairedBody });
  };

  sync();
  return {
    element: rootSlot,
    update(next) {
      if (next.pairingOpen && !props.pairingOpen) state.open = true;
      props = next;
      sync();
    },
  };
}

type AvailablePrivateComputersView = Extract<PrivateComputersView, { available: true }>;
type PrivateProps = { readonly view: AvailablePrivateComputersView; readonly services: ComputersServices };

/** The paired account as Your account shows one: its number in view, and the rest behind Details. */
function createPrivateCredits(scope: Scope, initial: PrivateProps): ControlHandle<HTMLElement, PrivateProps> {
  let props = initial;
  let lastAccount: AvailablePrivateComputersView['account'] | undefined;
  const balance = createStats({ label: t.private.credits, items: [], data: { 'data-private-own-account': true } });
  const balanceSlot = createSlot();
  const bodySlot = createSlot();
  const disclosure = createDisclosure({ quiet: true, summary: t.account.details, open: false, data: { 'data-private-account': true }, children: [bodySlot] });
  props.services.privateComputers.setAccountOpen(true);
  scope.onCleanup(() => props.services.privateComputers.setAccountOpen(false));

  const sync = (): void => {
    const { view, services } = props;
    if (lastAccount && view.account === lastAccount) return;
    lastAccount = view.account;
    const account = view.account?.data ?? null;
    if (account?.balance) balance.update({ label: t.private.credits, items: account.balance, data: { 'data-private-own-account': true } });
    setChildren(balanceSlot, account?.balance ? balance.element : null);
    if (!account) {
      setChildren(bodySlot, Text({ variant: 'small', muted: true, children: view.account?.error || t.private.loading }));
      return;
    }
    setChildren(
      bodySlot,
      account.balance ? null : Text({ variant: 'small', muted: true, children: t.private.noAccount }),
      account.balanceDetails.length ? Facts({ items: account.balanceDetails }, scope) : null,
      account.activity ? ActivityList({ rows: account.activity, empty: t.account.noActivity }) : Text({ variant: 'small', muted: true, children: t.private.noStatement }),
      account.others.length ? Text({ variant: 'caption', muted: true, children: t.private.others }) : null,
      account.others.length ? Facts({ items: account.others }, scope) : null,
      account.hasStatement ? Row({ children: createButton({ variant: 'quiet', label: t.account.saveStatement, onPress: quietPrivate(() => services.privateComputers.saveStatement()), data: { 'data-private-statement': true } }).element }) : null,
    );
  };

  sync();
  return { element: Stack({ gap: 'sm', children: [balanceSlot, disclosure.element] }), update(next) { props = next; sync(); } };
}

function createPrivateHandles(
  scope: Scope,
  initial: PrivateProps,
  onAddress: (v: string) => void,
  onSecret: (v: string) => void,
) {
  const computersSlot = createSlot();
  const computersList = keyedList(
    computersSlot,
    (computer: AvailablePrivateComputersView['computers'][number]) => computer.id,
    (initialComp) => {
      const rowScope = scope.child();
      const facts = createFacts(rowScope, { items: initialComp.facts });
      const sheet = createDetailSheet(rowScope, { title: initialComp.name, status: initialComp.status, closeLabel: t.close, data: { 'data-private-computer': initialComp.id, 'data-private-tone': initialComp.tone }, children: facts.element });
      return {
        element: sheet.element,
        update(computer) {
          facts.update({ items: computer.facts });
          sheet.update({ title: computer.name, status: computer.status, closeLabel: t.close, data: { 'data-private-computer': computer.id, 'data-private-tone': computer.tone }, children: facts.element });
        },
        dispose: () => rowScope.dispose(),
      };
    },
  );
  scope.onCleanup(() => computersList.dispose());

  const addressField = createField({ type: 'url', label: t.private.address, placeholder: t.private.addressPlaceholder, required: true, value: '', onChange: onAddress });
  const secretField = createField({ type: 'password', label: t.private.secret, autoComplete: 'off', required: true, value: '', onChange: onSecret });
  const connectBtn = createButton({ label: t.private.connect, data: { 'data-private-connect': true } });
  const disconnectBtn = createButton({ variant: 'quiet', label: t.private.disconnect, data: { 'data-private-disconnect': true } });
  return {
    headerItem: createListItem({ title: t.private.title, status: initial.view.status, data: { 'data-private-computers': true } }),
    addressField, secretField, connectBtn,
    connectDisclosure: createDisclosure({ quiet: true, summary: t.private.connectTitle, data: { 'data-private-pair': true }, children: [Text({ variant: 'small', muted: true, children: t.private.explain }), addressField.element, secretField.element, Row({ children: connectBtn.element })] }),
    connectSlot: createSlot(),
    computersSlot, computersList,
    creditsSlot: createSlot(),
    disconnectBtn, disconnectRow: Row({ children: disconnectBtn.element }), disconnectSlot: createSlot(),
    errorNotice: createNotice({ tone: 'error', data: { 'data-private-error': true }, children: null }),
  };
}

function createPrivateComputers(scope: Scope, initial: PrivateProps): ControlHandle<HTMLDivElement, PrivateProps> {
  let props = initial;
  let address = '';
  let secret = '';
  const creditsSlot = createScopedSlot(scope);
  const h = createPrivateHandles(scope, initial, (v) => { address = v; sync(); }, (v) => { secret = v; sync(); });

  const sync = (): void => {
    const { view, services } = props;
    const pending = Boolean(view.pending);
    h.headerItem.update({ title: t.private.title, status: view.status, data: { 'data-private-computers': true } });
    if (!view.connected) {
      h.addressField.update({ type: 'url', label: t.private.address, placeholder: t.private.addressPlaceholder, required: true, value: address, onChange: (v) => { address = v; sync(); } });
      h.secretField.update({ type: 'password', label: t.private.secret, autoComplete: 'off', required: true, value: secret, onChange: (v) => { secret = v; sync(); } });
      h.connectBtn.update({
        label: t.private.connect,
        onPress: pending || !address.trim() || !secret ? undefined : () => void services.privateComputers.connect(address, secret).then(() => { if (!scope.disposed) { secret = ''; sync(); } }, () => {}),
        data: { 'data-private-connect': true },
      });
      setChildren(h.connectSlot, h.connectDisclosure.element);
    } else setChildren(h.connectSlot);

    h.computersList.update(view.computers);
    if (view.connected) {
      const nextKey = view.requesterId || 'connected';
      creditsSlot.show(nextKey, (s) => createPrivateCredits(s, { view, services }), (handle) => handle.update({ view, services }));
    } else creditsSlot.clear();

    if (view.hasRequester) {
      h.disconnectBtn.update({ variant: 'quiet', label: t.private.disconnect, onPress: pending ? undefined : quietPrivate(() => services.privateComputers.disconnect()), data: { 'data-private-disconnect': true } });
      setChildren(h.disconnectSlot, h.disconnectRow);
    } else setChildren(h.disconnectSlot);
    h.errorNotice.update({ tone: 'error', data: { 'data-private-error': true }, children: view.error || null });
  };

  sync();
  const root = Stack({ gap: 'sm', children: [h.headerItem.element, h.connectSlot, h.computersSlot, creditsSlot.element, h.disconnectSlot, h.errorNotice.element] });
  return { element: root, update(next) { props = next; sync(); } };
}

function createInviteRow(scope: Scope, initial: GuestInvite, onRevoke: (id: string) => void) {
  let current = initial;
  const summaryText = createText(scope, { variant: 'small', children: initial.summary });
  const usageText = createText(scope, { variant: 'small', muted: true, children: initial.usage });
  const queuedText = createText(scope, { variant: 'small', muted: true, children: initial.queued });
  const queuedSlot = createSlot();
  const revokeBtn = createButton({ variant: 'quiet', label: t.invites.revoke, onPress: () => onRevoke(current.id), data: { 'data-circle-invite-revoke': initial.id } });
  const revokeRow = Row({ children: revokeBtn.element });
  const revokeSlot = createSlot();
  const containerSlot = createSlot();
  let lastState = '';

  const update = (row: GuestInvite): void => {
    current = row;
    summaryText.update({ variant: 'small', children: row.summary });
    usageText.update({ variant: 'small', muted: true, children: row.usage });
    if (row.queued) { queuedText.update({ variant: 'small', muted: true, children: row.queued }); setChildren(queuedSlot, queuedText.element); }
    else setChildren(queuedSlot);
    if (row.active) { revokeBtn.update({ variant: 'quiet', label: t.invites.revoke, onPress: () => onRevoke(current.id), data: { 'data-circle-invite-revoke': row.id } }); setChildren(revokeSlot, revokeRow); }
    else setChildren(revokeSlot);
    if (row.state !== lastState) {
      lastState = row.state;
      setChildren(containerSlot, Stack({ gap: 'xs', data: { 'data-circle-invite-row': row.id, 'data-circle-invite-state': row.state }, children: [summaryText.element, usageText.element, queuedSlot, revokeSlot] }));
    }
  };
  update(initial);
  return { element: containerSlot, update };
}

type InviteLimitsState = { readonly hours: string; readonly maxRequests: string; readonly maxOutputTokens: string };

function createGuestInviteHandles(
  scope: Scope,
  initialLimits: InviteLimitsState,
  onCreate: () => void,
  onRefresh: () => void,
  setLimit: (name: keyof InviteLimitsState) => (v: string) => void,
  onRevoke: (id: string) => void,
) {
  const hoursField = createField({ type: 'number', label: t.invites.hours, min: 1, max: 720, required: true, value: initialLimits.hours, onChange: setLimit('hours') });
  const requestsField = createField({ type: 'number', label: t.invites.requests, min: 1, max: 1000, required: true, value: initialLimits.maxRequests, onChange: setLimit('maxRequests') });
  const tokensField = createField({ type: 'number', label: t.invites.tokens, min: 1, max: 32768, required: true, value: initialLimits.maxOutputTokens, onChange: setLimit('maxOutputTokens') });
  const limitsBody = Stack({ gap: 'sm', children: [hoursField.element, requestsField.element, tokensField.element] });
  const limitsSheet = createDetailSheet(scope, { title: t.invites.limits, status: '', closeLabel: t.close, children: limitsBody });
  const sharedField = createField({ type: 'url', label: t.invites.link, readOnly: true, value: '', onChange: () => undefined, data: { 'data-circle-invite-link': true } });
  const copyBtn = createButton({ variant: 'quiet', label: t.invites.copy, data: { 'data-circle-invite-copy': true } });
  const sharedStack = Stack({ gap: 'sm', data: { 'data-circle-invite-share': true }, children: [sharedField.element, Row({ children: copyBtn.element })] });
  const sharedSlot = createSlot();
  const rowsListEl = List({ data: { 'data-circle-invite-list': true }, children: null });
  const rowsKeyed = keyedList(rowsListEl, (row: GuestInvite) => row.id, (row) => createInviteRow(scope, row, onRevoke));
  scope.onCleanup(() => rowsKeyed.dispose());
  const createBtn = createButton({ label: t.invites.create, onPress: onCreate, data: { 'data-circle-invite-submit': true } });
  const refreshBtn = createButton({ variant: 'quiet', label: t.invites.refresh, onPress: onRefresh, data: { 'data-circle-invite-refresh': true } });
  const statusLine = createStatusLine({ data: { 'data-circle-invite-status': true }, children: '' });
  const rowsSlot = createSlot();
  const bodyChildren: DomChild[] = [
    Stack({ gap: 'sm', data: { 'data-circle-invite-create': true }, children: [Text({ variant: 'small', muted: true, children: t.invites.explain }), Row({ children: [createBtn.element, refreshBtn.element] }), List({ children: limitsSheet.element }), Text({ variant: 'caption', muted: true, children: t.invites.policy })] }),
    sharedSlot, rowsSlot, statusLine.element,
  ];
  return { hoursField, requestsField, tokensField, limitsBody, limitsSheet, sharedField, copyBtn, sharedStack, sharedSlot, rowsListEl, rowsKeyed, emptyRows: EmptyState({ title: t.invites.title, description: t.invites.explain, data: { 'data-circle-invite-list': true } }), rowsSlot, createBtn, statusLine, bodyChildren };
}

function syncGuestInviteHandles(
  scope: Scope,
  h: ReturnType<typeof createGuestInviteHandles>,
  services: ComputersServices,
  state: { limits: InviteLimitsState; rows: ReadonlyArray<GuestInvite>; shared: { readonly id: string; readonly link: string } | null; status: string; busy: boolean },
  onCreate: () => void,
  setLimit: (name: keyof InviteLimitsState) => (v: string) => void,
  setStatus: (text: string) => void,
): void {
  h.createBtn.update({ label: t.invites.create, onPress: state.busy ? undefined : onCreate, data: { 'data-circle-invite-submit': true } });
  h.hoursField.update({ type: 'number', label: t.invites.hours, min: 1, max: 720, required: true, value: state.limits.hours, onChange: setLimit('hours') });
  h.requestsField.update({ type: 'number', label: t.invites.requests, min: 1, max: 1000, required: true, value: state.limits.maxRequests, onChange: setLimit('maxRequests') });
  h.tokensField.update({ type: 'number', label: t.invites.tokens, min: 1, max: 32768, required: true, value: state.limits.maxOutputTokens, onChange: setLimit('maxOutputTokens') });
  h.limitsSheet.update({ title: t.invites.limits, status: `${state.limits.hours}h · ${state.limits.maxRequests} req · ${state.limits.maxOutputTokens} tok`, closeLabel: t.close, children: h.limitsBody });
  if (state.shared) {
    const copied = state.shared.link;
    h.sharedField.update({ type: 'url', label: t.invites.link, readOnly: true, value: copied, onChange: () => undefined, data: { 'data-circle-invite-link': true } });
    h.copyBtn.update({ variant: 'quiet', label: t.invites.copy, onPress: () => services.invites.copy(copied).then(() => { if (!scope.disposed) setStatus(t.invites.copied); }, () => { if (!scope.disposed) setStatus(t.invites.selectCopy); }), data: { 'data-circle-invite-copy': true } });
    setChildren(h.sharedSlot, h.sharedStack);
  } else setChildren(h.sharedSlot);
  if (state.rows.length > 0) { h.rowsKeyed.update(state.rows); setChildren(h.rowsSlot, h.rowsListEl); }
  else { h.rowsKeyed.update([]); setChildren(h.rowsSlot, h.emptyRows); }
  h.statusLine.update({ data: { 'data-circle-invite-status': true }, children: state.status });
}

function createGuestInvites(scope: Scope, initialServices: ComputersServices) {
  let services = initialServices;
  let open = false;
  let requestGen = 0;
  const state = { limits: { hours: '24', maxRequests: '10', maxOutputTokens: '256' }, rows: [] as ReadonlyArray<GuestInvite>, shared: null as { readonly id: string; readonly link: string } | null, status: '', busy: false };
  scope.onCleanup(() => { requestGen += 1; });

  const run = (action: () => Promise<void>): void => {
    if (state.busy) return;
    const gen = ++requestGen;
    state.busy = true; state.status = ''; sync();
    action().then(() => services.invites.list())
      .then((next) => { if (!scope.disposed && gen === requestGen) { state.rows = next; state.shared = state.shared && next.some((r) => r.id === state.shared?.id && r.active) ? state.shared : null; } })
      .catch((cause: unknown) => { if (!scope.disposed && gen === requestGen) state.status = errorMessage(cause); })
      .finally(() => { if (!scope.disposed && gen === requestGen) { state.busy = false; sync(); } });
  };
  const create = (): void => {
    const hours = Number(state.limits.hours), maxRequests = Number(state.limits.maxRequests), maxOutputTokens = Number(state.limits.maxOutputTokens);
    const whole = (value: number, max: number) => Number.isInteger(value) && value >= 1 && value <= max;
    if (!whole(hours, 720) || !whole(maxRequests, 1000) || !whole(maxOutputTokens, 32768)) { state.status = t.invites.invalid; sync(); return; }
    run(async () => { const invite = await services.invites.issue({ hours, maxRequests, maxOutputTokens }); if (!scope.disposed) { state.shared = invite; state.status = t.invites.ready; } });
  };
  const setLimit = (name: keyof InviteLimitsState) => (value: string) => { state.limits = { ...state.limits, [name]: value }; sync(); };
  const onRevoke = (id: string) => run(async () => { const text = await services.invites.revoke(id); if (!scope.disposed) { if (state.shared?.id === id) state.shared = null; state.status = text; } });
  const h = createGuestInviteHandles(scope, state.limits, create, () => run(async () => undefined), setLimit, onRevoke);
  const disclosure = createDisclosure({ quiet: true, summary: t.invites.title, open, onToggle: (next) => { open = next; sync(); if (next) run(async () => undefined); }, data: { 'data-circle-invites': true }, children: h.bodyChildren });
  const sync = (): void => {
    syncGuestInviteHandles(scope, h, services, state, create, setLimit, (text) => { state.status = text; sync(); });
    disclosure.update({ quiet: true, summary: t.invites.title, open, onToggle: (next) => { open = next; sync(); if (next) run(async () => undefined); }, data: { 'data-circle-invites': true }, children: h.bodyChildren });
  };
  sync();
  return { element: disclosure.element, update(next: ComputersServices) { services = next; sync(); } };
}

export type YourComputersProps = { readonly view: ComputersView; readonly services: ComputersServices; readonly advanced: boolean;
  readonly pairingOpen?: boolean;
  /** Opens a new chat answered by the paired desktop. */
  readonly onAskPaired?: () => void };

function syncDirectChild<T, H extends { readonly element: HTMLElement; update(p: T): void }>(
  scope: Scope,
  active: boolean,
  current: { scope: Scope; handle: H } | null,
  create: (childScope: Scope, p: T) => H,
  props: T,
): { scope: Scope; handle: H } | null {
  if (active) {
    if (!current) { const s = scope.child(); return { scope: s, handle: create(s, props) }; }
    current.handle.update(props);
    return current;
  }
  current?.scope.dispose();
  return null;
}

/** Your computers: the paired desktop, the private computers of your native host, and guest links. */
export function createYourComputers(scope: Scope, initialProps: YourComputersProps): ControlHandle<HTMLDivElement, YourComputersProps> {
  let props = initialProps;
  const rootSlot = createSlot();
  const list = createList({ children: null });
  let ownerEntry: { scope: Scope; handle: ControlHandle<HTMLDivElement, OwnerPairingProps> } | null = null;
  let privateEntry: { scope: Scope; handle: ControlHandle<HTMLDivElement, PrivateProps> } | null = null;
  let invitesEntry: { scope: Scope; handle: ReturnType<typeof createGuestInvites> } | null = null;

  const section = Section({ title: t.yours.title, children: list.element });
  let sectionMounted = false;
  const disposeAll = (): void => {
    ownerEntry?.scope.dispose(); ownerEntry = null;
    privateEntry?.scope.dispose(); privateEntry = null;
    invitesEntry?.scope.dispose(); invitesEntry = null;
    list.update({ children: null });
  };
  scope.onCleanup(disposeAll);

  const sync = (): void => {
    const { view, services, advanced } = props;
    const privateView = view.privateComputers;
    // Pairing is always offered; the native program's computers and guest links wait for Technical details.
    const showPrivate = advanced && privateView.available;
    const showInvites = advanced && view.circleInvites;
    if (!view.ownerPairing && !showPrivate && !showInvites) {
      disposeAll();
      if (sectionMounted) { sectionMounted = false; setChildren(rootSlot); }
      return;
    }
    if (!sectionMounted) { sectionMounted = true; setChildren(rootSlot, section); }
    ownerEntry = syncDirectChild(scope, Boolean(view.ownerPairing), ownerEntry, createOwnerPairing, { view: view.ownerPairing!, services, onAsk: props.onAskPaired, pairingOpen: props.pairingOpen });
    privateEntry = syncDirectChild(scope, showPrivate, privateEntry, createPrivateComputers, { view: privateView as AvailablePrivateComputersView, services });
    invitesEntry = syncDirectChild(scope, showInvites, invitesEntry, createGuestInvites, services);
    list.update({ children: [ownerEntry?.handle.element ?? null, privateEntry?.handle.element ?? null, invitesEntry?.handle.element ?? null] });
  };

  sync();
  return { element: rootSlot, update(next) { props = next; sync(); } };
}

/** Your computers: the paired desktop, the private computers of your native host, and guest links. */
export function YourComputers(props: YourComputersProps, scope: Scope): HTMLDivElement {
  return createYourComputers(scope, props).element;
}
