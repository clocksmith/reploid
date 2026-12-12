import { createSlot, setChildren, type DomChild, type Scope } from '@reploid/poolday-dom';
import {
  Stack,
  Text,
  createButton,
  createDialog,
  createDisclosure,
  createStatusLine,
  createText,
  errorMessage,
  type ControlHandle,
} from '@reploid/poolday-ui';
import { computers as t } from '../../../l10n/computers';
import type { ComputersServices, PairingTarget } from '../domain/services';

type Step =
  | { readonly kind: 'request' }
  | { readonly kind: 'waiting' }
  | {
      readonly kind: 'done';
      readonly heading: string;
      readonly message: string;
      readonly detail: string;
      readonly paired: boolean;
    };

export type PairingLinkDialogProps = {
  readonly services: ComputersServices;
  readonly presentation?: 'modal' | 'inline';
  /** After a successful pairing, opens a new chat answered by the paired desktop. */
  readonly onAsk?: () => void;
};

function createPairingBody(scope: Scope, target: PairingTarget) {
  const messageSlot = createSlot();
  const messageLine = createStatusLine({
    muted: false,
    data: { 'data-pairing-message': true },
    children: '',
  });
  const detailSlot = createSlot();
  const detailText = createText(scope, {
    variant: 'caption',
    muted: true,
    wrapAnywhere: true,
    data: { 'data-pairing-connection': true },
    children: '',
  });
  const detailsDisclosure = createDisclosure({
    quiet: true,
    summary: t.pairingLink.details,
    children: [
      Text({
        variant: 'caption',
        muted: true,
        wrapAnywhere: true,
        data: { 'data-pairing-identity': true },
        children: t.pairingLink.desktopId(target.hostParticipantId),
      }),
      detailSlot,
    ],
  });
  const element = Stack({ gap: 'sm', children: [messageSlot, detailsDisclosure.element] });

  const update = (step: Step): void => {
    if (step.kind === 'done' && step.message) {
      messageLine.update({
        muted: false,
        data: { 'data-pairing-message': true },
        children: step.message,
      });
      setChildren(messageSlot, messageLine.element);
    } else {
      setChildren(messageSlot);
    }

    if (step.kind === 'done' && step.detail) {
      detailText.update({
        variant: 'caption',
        muted: true,
        wrapAnywhere: true,
        data: { 'data-pairing-connection': true },
        children: step.detail,
      });
      setChildren(detailSlot, detailText.element);
    } else {
      setChildren(detailSlot);
    }
  };

  return { element, update };
}

function titleForStep(step: Step, target: PairingTarget): string {
  const name = target.hostLabel || t.pairingLink.yourDesktop;
  if (step.kind === 'done') return step.heading;
  if (step.kind === 'waiting') return t.pairingLink.approve;
  return t.pairingLink.connectTo(name);
}

function footerPropsForStep(step: Step, onConnect: () => void, onClose: () => void, onAsk?: () => void) {
  // A real question for the new computer is the next step, not a test message.
  if (step.kind === 'done' && step.paired && onAsk) {
    return {
      variant: 'primary' as const,
      label: t.owner.ask,
      onPress: () => { onAsk(); onClose(); },
      data: { 'data-pairing-connect': true, 'data-pairing-ask': true, 'data-autofocus': true },
    };
  }
  if (step.kind === 'done') {
    return {
      variant: 'primary' as const,
      label: t.pairingLink.done,
      onPress: onClose,
      data: { 'data-pairing-connect': true, 'data-autofocus': true },
    };
  }
  return {
    variant: 'primary' as const,
    label: step.kind === 'waiting' ? t.pairingLink.waiting : t.pairingLink.connect,
    onPress: step.kind === 'waiting' ? undefined : onConnect,
    data: { 'data-pairing-connect': true, 'data-autofocus': true },
  };
}

function startPairRequest(
  scope: Scope,
  signal: AbortSignal,
  activeTarget: PairingTarget,
  getProps: () => PairingLinkDialogProps,
  finish: (heading: string, message: string, detail: string, paired: boolean) => void,
): void {
  getProps().services.owner.pair(activeTarget, { signal }).then(
    (result) => {
      if (signal.aborted || scope.disposed) return;
      const path = getProps().services.owner.transportPath();
      finish(
        activeTarget.hostLabel ? t.pairingLink.paired(result.hostLabel) : t.pairingLink.desktopPaired,
        '',
        path ? t.pairingLink.connection(path) : '',
        true,
      );
    },
    (cause: unknown) => {
      if (signal.aborted || scope.disposed) return;
      finish(
        t.pairingLink.failed,
        t.pairingLink.failedHelp,
        errorMessage(cause),
        false,
      );
    },
  );
}

function mountPairingDialog(
  scope: Scope,
  slot: HTMLDivElement,
  initialTarget: PairingTarget,
  getProps: () => PairingLinkDialogProps,
) {
  let target: PairingTarget | null = initialTarget;
  let step: Step = { kind: 'request' };
  const controller = new AbortController();
  scope.onCleanup(() => controller.abort());
  const dialogScope = scope.child();

  const body = createPairingBody(dialogScope, initialTarget);
  const footerButton = createButton(footerPropsForStep(step, () => {}, () => {}));
  const footerChildren: DomChild[] = [footerButton.element];

  const close = (): void => {
    controller.abort();
    getProps().services.owner.forgetLink();
    target = null;
    dialogScope.dispose();
    setChildren(slot);
  };
  const finish = (heading: string, message: string, detail: string, paired: boolean): void => {
    getProps().services.owner.forgetLink();
    step = { kind: 'done', heading, message, detail, paired };
    sync();
  };
  const connect = (): void => {
    if (!target) return;
    step = { kind: 'waiting' };
    sync();
    startPairRequest(scope, controller.signal, target, getProps, finish);
  };

  const dialog = createDialog(dialogScope, {
    title: titleForStep(step, initialTarget), open: true, presentation: getProps().presentation ?? 'modal',
    onClose: close, closeLabel: t.close, data: { 'data-owner-pairing-link': true }, footer: footerChildren, children: body.element,
  });
  const sync = (): void => {
    if (!target || dialogScope.disposed) return;
    body.update(step);
    footerButton.update(footerPropsForStep(step, connect, close, getProps().onAsk));
    dialog.update({
      title: titleForStep(step, target), open: true, presentation: getProps().presentation ?? 'modal',
      onClose: close, closeLabel: t.close, data: { 'data-owner-pairing-link': true }, footer: footerChildren, children: body.element,
    });
  };
  sync();
  setChildren(slot, dialog.element);
  return sync;
}

/**
 * Creates an updatable PairingLinkDialog handle that reads the pairing link from the address bar on mount,
 * offers Connect, waits for desktop approval, and removes itself from the DOM once dismissed.
 */
export function createPairingLinkDialog(
  scope: Scope,
  initialProps: PairingLinkDialogProps,
): ControlHandle<HTMLDivElement, PairingLinkDialogProps> {
  const slot = createSlot();
  let props = initialProps;
  const target = props.services.owner.linkTarget();
  const sync = target ? mountPairingDialog(scope, slot, target, () => props) : null;

  return {
    element: slot,
    update(next) {
      props = next;
      sync?.();
    },
  };
}

/**
 * A desktop's pairing link opened on this computer: one action, Connect, then Approve on your desktop, then the
 * result. The link is taken out of the address bar once it is used or dismissed, so a reload cannot reuse it.
 */
export function PairingLinkDialog(props: PairingLinkDialogProps, scope: Scope): HTMLDivElement {
  return createPairingLinkDialog(scope, props).element;
}
