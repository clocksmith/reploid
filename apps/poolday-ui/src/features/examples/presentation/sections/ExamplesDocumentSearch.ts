import { createSlot, nextId, setChildren, type Scope } from '@reploid/poolday-dom';
import {
  Button,
  Card,
  createButton,
  createCodeBlock,
  createDisclosure,
  createField,
  createFilePicker,
  createSingleChoice,
  createStatusLine,
  createText,
  createTextArea,
  createToggle,
  Disclosure,
  Row,
  Stack,
  Surface,
  Text,
} from '@reploid/poolday-ui';
import type { DocumentServices, DocumentSnapshot, TaskClass } from '../../domain/examples';
import { examples as t } from '../../../../l10n/examples';

const TASK_CLASSES: ReadonlyArray<TaskClass> = ['local-only', 'derived-remote', 'public-remote'];

function setupProps(view: DocumentSnapshot, getDocs: () => DocumentServices, bodySlot: HTMLElement, onOpen: () => void) {
  return {
    disc: { summary: t.documents.models, open: view.setupOpen, onToggle: (o: boolean) => getDocs().setSetupOpen(o), data: { 'data-document-setup': true } as const, children: bodySlot },
    picker: { label: t.documents.settings, accept: '.json', onFiles: (f: File[]) => getDocs().setModelsFile(f[0] ?? null), data: { 'data-document-models': true } as const },
    pickerBtn: { label: t.documents.chooseSettings, onPress: view.busy ? undefined : onOpen },
    trust: { title: t.documents.trust, checked: view.trusted, onChange: (on: boolean) => getDocs().setTrusted(on), controlData: { 'data-document-trust': true } as const },
    configure: { variant: 'primary' as const, label: t.documents.useModels, onPress: view.busy ? undefined : () => getDocs().configure(), data: { 'data-document-configure': true } as const },
    status: { variant: 'caption' as const, data: { 'data-document-model-status': true } as const, children: view.modelStatus },
  };
}

function createSetupDisclosure(initial: DocumentSnapshot, getDocs: () => DocumentServices) {
  const bodySlot = createSlot();
  const pickerBtn = createButton({ label: t.documents.chooseSettings });
  let modelsPicker: ReturnType<typeof createFilePicker>;
  const p = setupProps(initial, getDocs, bodySlot, () => modelsPicker.open());
  modelsPicker = createFilePicker({ ...p.picker, children: pickerBtn.element });
  pickerBtn.update(p.pickerBtn);
  const trustToggle = createToggle(p.trust);
  const configureBtn = createButton(p.configure);
  const modelStatus = createText(undefined, p.status);
  setChildren(
    bodySlot,
    modelsPicker.element,
    trustToggle.element,
    Row({ gap: 'sm', children: configureBtn.element }),
    modelStatus.element,
    Button({ variant: 'quiet', label: t.documents.whereSettings, href: t.documents.settingsHelp, external: true }),
  );
  const disclosure = createDisclosure(p.disc);
  let initialized = false;
  let wasOpen = false;

  const update = (view: DocumentSnapshot): void => {
    const next = setupProps(view, getDocs, bodySlot, () => modelsPicker.open());
    disclosure.update(next.disc);
    if (initialized && !view.setupOpen && !wasOpen) return;
    initialized = true;
    wasOpen = view.setupOpen;
    modelsPicker.update({ ...next.picker, children: pickerBtn.element });
    pickerBtn.update(next.pickerBtn);
    trustToggle.update(next.trust);
    configureBtn.update(next.configure);
    modelStatus.update(next.status);
  };

  return { element: disclosure.element, update };
}

function createSharePreview(initial: NonNullable<DocumentSnapshot['preview']>, shareConsent: boolean, sendDisabled: boolean, getDocs: () => DocumentServices) {
  const scopeText = createText(undefined, { variant: 'small', children: initial.scope });
  const recipientText = createText(undefined, { variant: 'small', children: initial.recipient });
  const inputCode = createCodeBlock({ children: initial.input });
  const techCode = createCodeBlock({ children: initial.technical });
  const consentToggle = createToggle({ title: t.documents.shareConsent, checked: shareConsent, onChange: (on) => getDocs().setShareConsent(on), controlData: { 'data-document-share-consent': true } });
  const sendBtn = createButton({ variant: 'primary', label: t.documents.send, onPress: sendDisabled ? undefined : () => getDocs().sendShare(), data: { 'data-document-send-share': true } });

  const element = Stack({
    gap: 'sm',
    data: { 'data-document-share-preview': true },
    children: [
      scopeText.element,
      recipientText.element,
      Disclosure({ summary: t.documents.reviewInput, children: inputCode.element }),
      Disclosure({ summary: t.documents.technical, children: techCode.element }),
      consentToggle.element,
      Row({ gap: 'sm', children: sendBtn.element }),
    ],
  });

  const update = (preview: NonNullable<DocumentSnapshot['preview']>, nextConsent: boolean, nextDisabled: boolean): void => {
    scopeText.update({ variant: 'small', children: preview.scope });
    recipientText.update({ variant: 'small', children: preview.recipient });
    inputCode.update({ children: preview.input });
    techCode.update({ children: preview.technical });
    consentToggle.update({ title: t.documents.shareConsent, checked: nextConsent, onChange: (on) => getDocs().setShareConsent(on), controlData: { 'data-document-share-consent': true } });
    sendBtn.update({ variant: 'primary', label: t.documents.send, onPress: nextDisabled ? undefined : () => getDocs().sendShare(), data: { 'data-document-send-share': true } });
  };

  return { element, update };
}

function shareProps(view: DocumentSnapshot, getDocs: () => DocumentServices) {
  return {
    taskClass: {
      label: t.documents.taskClass,
      value: view.taskClass,
      onChange: (value: TaskClass) => getDocs().setTaskClass(value),
      disabled: view.busy,
      options: TASK_CLASSES.map((value) => ({ value, title: t.documents.taskClasses[value], inputData: { 'data-document-task-class': value } })),
    },
    status: { data: { 'data-document-share-status': true } as const, children: view.shareStatus },
    task: {
      label: t.documents.shareTask,
      rows: 3,
      maxLength: 16384,
      value: view.shareTask,
      onChange: (value: string) => getDocs().setShareTask(value),
      placeholder: t.documents.sharePlaceholder,
      disabled: view.taskDisabled,
      data: { 'data-document-share-task': true } as const,
    },
    review: { variant: 'quiet' as const, label: t.documents.review, onPress: view.reviewDisabled ? undefined : () => getDocs().reviewShare(), data: { 'data-document-review-share': true } as const },
  };
}

function createShareDisclosure(initial: DocumentSnapshot, getDocs: () => DocumentServices) {
  const p = shareProps(initial, getDocs);
  const taskClassChoice = createSingleChoice<TaskClass>(p.taskClass);
  const shareStatus = createStatusLine(p.status);
  const shareTask = createTextArea(p.task);
  const reviewBtn = createButton(p.review);
  const previewSlot = createSlot();
  let previewHandle: ReturnType<typeof createSharePreview> | null = null;
  const bodySlot = createSlot();
  setChildren(bodySlot, taskClassChoice.element, shareStatus.element, shareTask.element, Row({ gap: 'sm', children: reviewBtn.element }), previewSlot);
  const element = Disclosure({ summary: t.documents.share, data: { 'data-document-share': true }, children: bodySlot });

  const update = (view: DocumentSnapshot): void => {
    const next = shareProps(view, getDocs);
    taskClassChoice.update(next.taskClass);
    shareStatus.update(next.status);
    shareTask.update(next.task);
    reviewBtn.update(next.review);
    if (view.preview) {
      if (!previewHandle) {
        previewHandle = createSharePreview(view.preview, view.shareConsent, view.sendDisabled, getDocs);
        setChildren(previewSlot, previewHandle.element);
      } else previewHandle.update(view.preview, view.shareConsent, view.sendDisabled);
    } else if (previewHandle) {
      previewHandle = null;
      setChildren(previewSlot, null);
    }
  };

  update(initial);
  return { element, update };
}

function createOutputsSlots() {
  const answerSlot = createSlot();
  const resultsSlot = createSlot();
  const evidenceSlot = createSlot();
  let answerText: ReturnType<typeof createText> | null = null;
  let evidenceCode: ReturnType<typeof createCodeBlock> | null = null;
  let prevMatches: DocumentSnapshot['matches'] | undefined;

  const update = (view: DocumentSnapshot): void => {
    if (view.answer !== '') {
      if (!answerText) {
        answerText = createText(undefined, { children: view.answer });
        setChildren(answerSlot, Stack({ gap: 'xs', data: { 'data-document-answer-output': true }, children: [Text({ variant: 'small', muted: true, children: t.documents.answerLabel }), answerText.element] }));
      } else answerText.update({ children: view.answer });
    } else if (answerText) {
      answerText = null;
      setChildren(answerSlot, null);
    }

    if (view.matches !== prevMatches) {
      prevMatches = view.matches;
      setChildren(
        resultsSlot,
        view.matches.length > 0
          ? Stack({
              gap: 'sm',
              data: { 'data-document-results': true },
              children: [
                Text({ variant: 'small', muted: true, children: t.documents.resultsLabel }),
                ...view.matches.map((match, index) => Card({ title: match.title, data: { 'data-document-result': index }, children: Text({ variant: 'small', children: match.text }) })),
              ],
            })
          : null,
      );
    }

    if (view.evidence !== '') {
      if (!evidenceCode) {
        evidenceCode = createCodeBlock({ children: view.evidence });
        setChildren(evidenceSlot, Disclosure({ summary: t.documents.evidence, data: { 'data-document-evidence': true }, children: evidenceCode.element }));
      } else evidenceCode.update({ children: view.evidence });
    } else if (evidenceCode) {
      evidenceCode = null;
      setChildren(evidenceSlot, null);
    }
  };

  return { answerSlot, resultsSlot, evidenceSlot, update };
}

function docControlsProps(view: DocumentSnapshot, getDocs: () => DocumentServices, onOpenFiles: () => void) {
  return {
    status: { muted: false, data: { 'data-document-status': true } as const, children: view.status },
    files: { label: t.documents.files, accept: '.txt,.md', multiple: true, onFiles: (f: File[]) => getDocs().addDocuments(f), data: { 'data-document-files': true } as const },
    filesBtn: { label: t.documents.chooseFiles, onPress: view.busy ? undefined : onOpenFiles },
    corpus: { variant: 'caption' as const, data: { 'data-document-corpus': true } as const, children: view.corpus },
    query: { label: t.documents.question, value: view.query, onChange: (v: string) => getDocs().setQuery(v), required: true, maxLength: 4096, autoComplete: 'off', data: { 'data-document-query': true } as const },
    rerank: { title: t.documents.rerank, checked: view.rerank, onChange: (on: boolean) => getDocs().setRerank(on), disabled: !view.rerankAvailable, controlData: { 'data-document-rerank': true } as const },
    answer: { title: t.documents.answer, checked: view.answerRequested, onChange: (on: boolean) => getDocs().setAnswer(on), disabled: !view.answerAvailable, controlData: { 'data-document-answer': true } as const },
    search: { variant: 'primary' as const, label: t.documents.search, onPress: view.submitDisabled ? undefined : () => getDocs().search(), data: { 'data-document-submit': true } as const },
  };
}

function syncDocControls(
  view: DocumentSnapshot,
  getDocs: () => DocumentServices,
  handles: {
    statusLine: ReturnType<typeof createStatusLine>;
    setupDisc: ReturnType<typeof createSetupDisclosure>;
    filesPicker: ReturnType<typeof createFilePicker>;
    filesBtn: ReturnType<typeof createButton>;
    corpusText: ReturnType<typeof createText>;
    queryField: ReturnType<typeof createField>;
    rerankToggle: ReturnType<typeof createToggle>;
    answerToggle: ReturnType<typeof createToggle>;
    searchBtn: ReturnType<typeof createButton>;
    cancelSlot: HTMLElement;
    cancelRef: { current: ReturnType<typeof createButton> | null };
    shareDisc: ReturnType<typeof createShareDisclosure>;
    outputs: ReturnType<typeof createOutputsSlots>;
  },
): void {
  const next = docControlsProps(view, getDocs, () => handles.filesPicker.open());
  handles.statusLine.update(next.status);
  handles.setupDisc.update(view);
  handles.filesPicker.update({ ...next.files, children: handles.filesBtn.element });
  handles.filesBtn.update(next.filesBtn);
  handles.corpusText.update(next.corpus);
  handles.queryField.update(next.query);
  handles.rerankToggle.update(next.rerank);
  handles.answerToggle.update(next.answer);
  handles.searchBtn.update(next.search);
  if (view.cancelVisible) {
    if (!handles.cancelRef.current) {
      handles.cancelRef.current = createButton({ variant: 'quiet', label: t.documents.cancel, onPress: () => getDocs().cancel(), data: { 'data-document-cancel': true } });
      setChildren(handles.cancelSlot, handles.cancelRef.current.element);
    }
  } else if (handles.cancelRef.current) {
    handles.cancelRef.current = null;
    setChildren(handles.cancelSlot, null);
  }
  handles.shareDisc.update(view);
  handles.outputs.update(view);
}

/**
 * Local document search: models, documents, the question and its options, an optional shared task, results. Sharing a
 * task needs the network, so a page asking a Node server (`peerNetwork: false`) leaves it out.
 */
export function createDocumentSearch(scope: Scope, props: { readonly documents: DocumentServices; readonly peerNetwork?: boolean }) {
  let currentDocs = props.documents;
  const initial = currentDocs.getSnapshot();
  const filesBtn = createButton({ label: t.documents.chooseFiles });
  let filesPicker: ReturnType<typeof createFilePicker>;
  const p = docControlsProps(initial, () => currentDocs, () => filesPicker.open());
  filesPicker = createFilePicker({ ...p.files, children: filesBtn.element });
  filesBtn.update(p.filesBtn);
  const heading = nextId('doc-search');
  const cancelRef = { current: null as ReturnType<typeof createButton> | null };
  const handles = {
    statusLine: createStatusLine(p.status),
    setupDisc: createSetupDisclosure(initial, () => currentDocs),
    filesPicker,
    filesBtn,
    corpusText: createText(scope, p.corpus),
    queryField: createField(p.query),
    rerankToggle: createToggle(p.rerank),
    answerToggle: createToggle(p.answer),
    searchBtn: createButton(p.search),
    cancelSlot: createSlot(),
    cancelRef,
    shareDisc: createShareDisclosure(initial, () => currentDocs),
    outputs: createOutputsSlots(),
  };
  const clearBtn = createButton({ variant: 'quiet', label: t.documents.clear, onPress: () => currentDocs.clear(), data: { 'data-document-clear': true } });

  const element = Surface({
    as: 'section',
    labelledBy: heading,
    data: { 'data-document-search': true },
    children: Stack({
      gap: 'md',
      children: [
        Text({ variant: 'heading', as: 'h2', id: heading, children: t.documents.heading }),
        Text({ variant: 'caption', children: t.documents.intro }),
        handles.statusLine.element,
        handles.setupDisc.element,
        handles.filesPicker.element,
        handles.corpusText.element,
        handles.queryField.element,
        handles.rerankToggle.element,
        handles.answerToggle.element,
        Row({ gap: 'sm', children: [handles.searchBtn.element, handles.cancelSlot, clearBtn.element] }),
        props.peerNetwork === false ? null : handles.shareDisc.element,
        handles.outputs.answerSlot,
        handles.outputs.resultsSlot,
        handles.outputs.evidenceSlot,
      ],
    }),
  });

  const sync = (): void => syncDocControls(currentDocs.getSnapshot(), () => currentDocs, handles);
  let unsub = scope.subscribe(currentDocs.subscribe, sync);
  sync();

  return {
    element,
    update(next: { readonly documents: DocumentServices }) {
      if (next.documents === currentDocs) return;
      unsub();
      currentDocs = next.documents;
      unsub = scope.subscribe(currentDocs.subscribe, sync);
      sync();
    },
  };
}

/** Local document search: models, documents, the question and its options, an optional shared task, results. */
export function DocumentSearch(props: { readonly documents: DocumentServices }, scope: Scope): HTMLElement {
  return createDocumentSearch(scope, props).element;
}
