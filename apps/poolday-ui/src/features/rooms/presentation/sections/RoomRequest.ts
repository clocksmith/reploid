import {
  Button,
  createDisclosure,
  createFacts,
  createField,
  createSingleChoice,
  createStatusLine,
  createTextArea,
  createToggle,
  Disclosure,
  Row,
  Stack,
  Text,
} from '@reploid/poolday-ui';
import type { RoomServices, RoomSnapshot } from '../../domain/rooms';
import { rooms as t } from '../../../../l10n/rooms';

type Props = { readonly view: RoomSnapshot; readonly services: RoomServices };

function requestControlProps(view: RoomSnapshot, getServices: () => RoomServices) {
  const d = view.draft;
  return {
    sequence: { label: t.sequence, rows: 3, value: d.sequence, onChange: (v: string) => getServices().setDraft('sequence', v), data: { 'data-pool-run-prompt': true } as const },
    model: { label: t.model, value: d.model, onChange: (v: string) => getServices().setDraft('model', v), options: view.models, data: { 'data-pool-run-model': true } as const },
    seqPub: { title: t.sequencePublic, checked: d.sequencePublic, onChange: (v: boolean) => getServices().setDraft('sequencePublic', v), controlData: { 'data-pool-run-sequence-public': true } as const },
    resPub: { title: t.researchPublic, checked: d.researchPublic, onChange: (v: boolean) => getServices().setDraft('researchPublic', v), controlData: { 'data-pool-run-research-public': true } as const },
    intentKind: { label: t.intent, value: d.intentKind, onChange: (v: string) => getServices().setDraft('intentKind', v), options: view.intentKinds, data: { 'data-pool-run-intent-kind': true } as const },
    intentLabel: { label: t.shortLabel, value: d.intentLabel, maxLength: 240, placeholder: t.shortLabelPlaceholder, onChange: (v: string) => getServices().setDraft('intentLabel', v), data: { 'data-pool-run-intent-label': true } as const },
    intentText: { label: t.intentText, rows: 3, maxLength: 8000, value: d.intentText, placeholder: t.intentTextPlaceholder, onChange: (v: string) => getServices().setDraft('intentText', v), data: { 'data-pool-run-intent-text': true } as const },
    policy: { label: t.verification, value: d.policy, onChange: (v: string) => getServices().setDraft('policy', v), options: view.policies, data: { 'data-pool-run-policy': true } as const },
    status: { data: { 'data-pool-run-status': true } as const, children: view.status },
  };
}

/** The research request: sequence, model, publication consent, the bounded question and verification. */
export function createRoomRequest(initial: Props) {
  let currentServices = initial.services;
  const p = requestControlProps(initial.view, () => currentServices);
  const sequence = createTextArea(p.sequence);
  const model = createSingleChoice(p.model);
  const packFacts = createFacts(undefined, { items: initial.view.pack });
  const packDisc = createDisclosure({ summary: t.modelDetails, quiet: true, data: { 'data-pool-pack-summary': true }, children: packFacts.element });
  const sequencePublic = createToggle(p.seqPub);
  const researchPublic = createToggle(p.resPub);
  const intentKind = createSingleChoice(p.intentKind);
  const intentLabel = createField(p.intentLabel);
  const intentText = createTextArea(p.intentText);
  const boundFields = t.bounds.map(([field, label, placeholder]) => ({
    field,
    label,
    placeholder,
    handle: createTextArea({ label, rows: 2, maxLength: 2000, value: initial.view.draft[field], placeholder, onChange: (v) => currentServices.setDraft(field, v), data: { 'data-pool-run-bound': field } }),
  }));
  const policy = createSingleChoice(p.policy);
  const statusLine = createStatusLine(p.status);

  const element = Stack({
    gap: 'md',
    data: { 'data-pool-room-1-request': true, 'data-pool-run': true },
    children: [
      Text({ variant: 'heading', as: 'h2', children: t.request }),
      sequence.element,
      model.element,
      packDisc.element,
      Stack({ gap: 'xs', children: [Text({ variant: 'label', muted: true, children: t.publication }), sequencePublic.element, researchPublic.element, Text({ variant: 'small', muted: true, children: t.publicationNote })] }),
      intentKind.element,
      intentLabel.element,
      intentText.element,
      Disclosure({ summary: t.bound, quiet: true, children: Stack({ gap: 'sm', children: boundFields.map((b) => b.handle.element) }) }),
      policy.element,
      Row({ justify: 'between', children: [statusLine.element, Button({ variant: 'primary', size: 'action', label: t.submit, disabled: true, data: { 'data-pool-run-submit': true } })] }),
    ],
  });

  const update = (next: Props): void => {
    currentServices = next.services;
    const np = requestControlProps(next.view, () => currentServices);
    sequence.update(np.sequence);
    model.update(np.model);
    packFacts.update({ items: next.view.pack });
    sequencePublic.update(np.seqPub);
    researchPublic.update(np.resPub);
    intentKind.update(np.intentKind);
    intentLabel.update(np.intentLabel);
    intentText.update(np.intentText);
    for (const b of boundFields) {
      b.handle.update({ label: b.label, rows: 2, maxLength: 2000, value: next.view.draft[b.field], placeholder: b.placeholder, onChange: (v) => currentServices.setDraft(b.field, v), data: { 'data-pool-run-bound': b.field } });
    }
    policy.update(np.policy);
    statusLine.update(np.status);
  };

  return { element, update };
}

/** The research request: sequence, model, publication consent, the bounded question and verification. */
export function RoomRequest(props: Props): HTMLElement {
  return createRoomRequest(props).element;
}
