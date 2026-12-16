import { keyedList, type Scope } from '@reploid/poolday-dom';
import {
  Button,
  createButton,
  createDisclosure,
  createField,
  createList,
  createListItem,
  createNotice,
  createSingleChoice,
  Row,
  Section,
  Stack,
  Text,
  type ControlHandle,
} from '@reploid/poolday-ui';
import { modelsStrings as t } from '../../../l10n/models';
import type { ModelRequestDraftInput, ModelRequestRecord, ModelRequestWillingness, ModelsServices } from '../domain/models';

const EMPTY_DRAFT: ModelRequestDraftInput = {
  url: '',
  task: '',
  alternative: '',
  acceptableWait: '',
  willingness: 'either',
};

function requestListItem(initial: ModelRequestRecord, services: () => ModelsServices) {
  const description = (req: ModelRequestRecord) => ({
    title: req.repo,
    status: t.draftStatus(req.task, req.alternative, req.acceptableWait,
      t.willingnessOptions.find(({ value }) => value === req.willingness)?.title ?? req.willingness),
  });
  const voteProps = (req: ModelRequestRecord) => ({
    variant: 'quiet' as const,
    label: req.voted ? t.votedDraft : t.voteDraft,
    pressed: req.voted,
    onPress: () => services().toggleVote(req.voteKey),
    data: { 'data-model-request-vote': req.repoKey },
  });
  const item = createListItem(description(initial));
  const vote = createButton(voteProps(initial));
  const remove = Button({
    variant: 'quiet',
    label: t.removeDraft,
    onPress: () => services().removeRequest(initial.repoKey),
    data: { 'data-model-request-remove': initial.repoKey },
  });
  return {
    element: Stack({
      gap: 'xs',
      data: { 'data-model-request-row': initial.repoKey },
      children: [item.element, Row({ gap: 'xs', children: [vote.element, remove] })],
    }),
    update(next: ModelRequestRecord) {
      item.update(description(next));
      vote.update(voteProps(next));
    },
  };
}

function createRequestFields() {
  let draft = EMPTY_DRAFT;
  const field = (key: Exclude<keyof ModelRequestDraftInput, 'willingness'>, label: string, placeholder: string, hook: string) => {
    const props: Parameters<typeof createField>[0] = {
      label, placeholder, type: key === 'url' ? 'url' : 'text', value: EMPTY_DRAFT[key],
      onChange: (value) => { draft = { ...draft, [key]: value }; },
      data: { [`data-model-request-${hook}`]: true },
    };
    const control = createField(props);
    return { element: control.element, reset: () => control.update(props) };
  };
  const fields = [
    field('url', t.hfUrlLabel, t.hfUrlPlaceholder, 'url'),
    field('task', t.taskLabel, t.taskPlaceholder, 'task'),
    field('alternative', t.alternativeLabel, t.alternativePlaceholder, 'alt'),
    field('acceptableWait', t.waitLabel, t.waitPlaceholder, 'wait'),
  ];
  const choiceProps = {
    label: t.willingnessLabel,
    value: EMPTY_DRAFT.willingness,
    options: t.willingnessOptions,
    onChange: (value: ModelRequestWillingness) => { draft = { ...draft, willingness: value }; },
    data: { 'data-model-request-willingness': true },
  };
  const choice = createSingleChoice(choiceProps);
  return {
    elements: [...fields.map(item => item.element), choice.element],
    read: () => draft,
    reset() {
      draft = EMPTY_DRAFT;
      for (const item of fields) item.reset();
      choice.update(choiceProps);
    },
  };
}

/** Local Hugging Face model request intake and deduplicated browser-only draft list. */
export function createModelRequestSection(
  scope: Scope,
  initialServices: ModelsServices,
): ControlHandle<HTMLElement, { readonly requests: ReadonlyArray<ModelRequestRecord>; readonly formError: string; readonly services: ModelsServices }> {
  let currentServices = initialServices;
  const form = createRequestFields();
  const errorNotice = createNotice({ tone: 'error', children: null, data: { 'data-model-request-error': true } });
  const draftsList = createList({ children: null, data: { 'data-model-request-list': true } });
  const drafts = keyedList<ModelRequestRecord>(draftsList.element, req => req.repoKey,
    req => requestListItem(req, () => currentServices));
  scope.onCleanup(() => drafts.dispose());

  const submitBtn = Button({
    variant: 'primary',
    label: t.submitRequest,
    onPress: () => {
      if (currentServices.submitRequest(form.read()).ok) form.reset();
    },
    data: { 'data-model-request-submit': true },
  });

  const draftsSection = Section({ title: t.draftsTitle, children: draftsList.element });
  const content = {
    summary: t.requestSection,
    data: { 'data-model-requests-section': true },
    children: Stack({
      gap: 'sm',
      children: [
        Text({ variant: 'small', muted: true, children: t.requestNote }),
        form.elements,
        errorNotice.element,
        Row({ children: submitBtn }),
        draftsSection,
      ],
    }),
  };
  const disclosure = createDisclosure(content);

  const update = ({ requests, formError, services }: { readonly requests: ReadonlyArray<ModelRequestRecord>; readonly formError: string; readonly services: ModelsServices }) => {
    currentServices = services;
    errorNotice.update({ tone: 'error', children: formError || null, data: { 'data-model-request-error': true } });
    draftsSection.hidden = requests.length === 0;
    drafts.update(requests);
    disclosure.update({ ...content, status: requests.length ? t.savedCount(requests.length) : undefined });
  };

  return { element: disclosure.element, update };
}
