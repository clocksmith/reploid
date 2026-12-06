import { setChildren, type Scope } from '@reploid/poolday-dom';
import {
  Button,
  createField,
  createList,
  createListItem,
  createNotice,
  createSingleChoice,
  Notice,
  Row,
  Section,
  Stack,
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

function requestListItem(req: ModelRequestRecord, services: ModelsServices): HTMLElement {
  return createListItem({
    title: req.repo,
    status: `${req.task} · Alt: ${req.alternative} · Wait: ${req.acceptableWait} · ${req.willingness} · Local draft`,
    trailing: Row({
      gap: 'xs',
      children: [
        Button({
          variant: 'quiet',
          label: req.voted ? t.votedDraft : t.voteDraft,
          onPress: () => services.toggleVote(req.voteKey),
          data: { 'data-model-request-vote': req.repoKey },
        }),
        Button({
          variant: 'quiet',
          label: t.removeDraft,
          onPress: () => services.removeRequest(req.repoKey),
          data: { 'data-model-request-remove': req.repoKey },
        }),
      ],
    }),
    data: { 'data-model-request-row': req.repoKey },
  }).element;
}

/** Local Hugging Face model request intake and deduplicated browser-only draft list. */
export function createModelRequestSection(
  _scope: Scope,
  initialServices: ModelsServices,
): ControlHandle<HTMLElement, { readonly requests: ReadonlyArray<ModelRequestRecord>; readonly formError: string; readonly services: ModelsServices }> {
  let currentServices = initialServices;
  let draft: ModelRequestDraftInput = { ...EMPTY_DRAFT };

  const urlField = createField({
    label: t.hfUrlLabel, type: 'url', value: draft.url, placeholder: t.hfUrlPlaceholder,
    onChange: (value) => { draft = { ...draft, url: value }; },
    data: { 'data-model-request-url': true },
  });
  const taskField = createField({
    label: t.taskLabel, value: draft.task, placeholder: t.taskPlaceholder,
    onChange: (value) => { draft = { ...draft, task: value }; },
    data: { 'data-model-request-task': true },
  });
  const altField = createField({
    label: t.alternativeLabel, value: draft.alternative, placeholder: t.alternativePlaceholder,
    onChange: (value) => { draft = { ...draft, alternative: value }; },
    data: { 'data-model-request-alt': true },
  });
  const waitField = createField({
    label: t.waitLabel, value: draft.acceptableWait, placeholder: t.waitPlaceholder,
    onChange: (value) => { draft = { ...draft, acceptableWait: value }; },
    data: { 'data-model-request-wait': true },
  });
  const willingnessChoice = createSingleChoice<ModelRequestWillingness>({
    label: t.willingnessLabel,
    value: draft.willingness,
    options: t.willingnessOptions,
    onChange: (value) => { draft = { ...draft, willingness: value }; },
    data: { 'data-model-request-willingness': true },
  });
  const errorNotice = createNotice({ tone: 'error', children: null, data: { 'data-model-request-error': true } });
  const draftsList = createList({ children: null, data: { 'data-model-request-list': true } });

  const submitBtn = Button({
    variant: 'primary',
    label: t.submitRequest,
    onPress: () => {
      const result = currentServices.submitRequest(draft);
      if (!result.ok) return;
      draft = { ...EMPTY_DRAFT };
      urlField.update({ label: t.hfUrlLabel, type: 'url', value: '', placeholder: t.hfUrlPlaceholder, onChange: (value) => { draft = { ...draft, url: value }; }, data: { 'data-model-request-url': true } });
      taskField.update({ label: t.taskLabel, value: '', placeholder: t.taskPlaceholder, onChange: (value) => { draft = { ...draft, task: value }; }, data: { 'data-model-request-task': true } });
      altField.update({ label: t.alternativeLabel, value: '', placeholder: t.alternativePlaceholder, onChange: (value) => { draft = { ...draft, alternative: value }; }, data: { 'data-model-request-alt': true } });
      waitField.update({ label: t.waitLabel, value: '', placeholder: t.waitPlaceholder, onChange: (value) => { draft = { ...draft, acceptableWait: value }; }, data: { 'data-model-request-wait': true } });
      willingnessChoice.update({ label: t.willingnessLabel, value: 'either', options: t.willingnessOptions, onChange: (value) => { draft = { ...draft, willingness: value }; }, data: { 'data-model-request-willingness': true } });
    },
    data: { 'data-model-request-submit': true },
  });

  const draftsSection = Section({ title: t.draftsTitle, children: draftsList.element });
  const element = Section({
    title: t.requestSection,
    note: t.requestNote,
    data: { 'data-model-requests-section': true },
    children: Stack({
      gap: 'sm',
      children: [
        Notice({ tone: 'neutral', children: t.requestNote }),
        urlField.element,
        taskField.element,
        altField.element,
        waitField.element,
        willingnessChoice.element,
        errorNotice.element,
        Row({ children: submitBtn }),
        draftsSection,
      ],
    }),
  });

  const update = ({ requests, formError, services }: { readonly requests: ReadonlyArray<ModelRequestRecord>; readonly formError: string; readonly services: ModelsServices }) => {
    currentServices = services;
    errorNotice.update({ tone: 'error', children: formError || null, data: { 'data-model-request-error': true } });
    draftsSection.hidden = requests.length === 0;
    setChildren(draftsList.element, requests.map((req) => requestListItem(req, currentServices)));
  };

  return { element, update };
}
