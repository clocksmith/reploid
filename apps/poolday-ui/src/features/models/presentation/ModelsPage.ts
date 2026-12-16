import { createSlot, keyedList, setChildren, type Scope } from '@reploid/poolday-dom';
import {
  Button,
  createBadge,
  createButton,
  createListItem,
  createNotice,
  EmptyState,
  Grow,
  List,
  Page,
  preferredDisclosure,
  Row,
  Section,
  Stack,
  Text,
} from '@reploid/poolday-ui';
import { modelsStrings as t } from '../../../l10n/models';
import type { ModelPageEntry, ModelsServices } from '../domain/models';
import { ModelDetailSection } from './ModelDetailSection';
import { createModelRequestSection } from './ModelRequestSection';

function modelStatus(model: ModelPageEntry) {
  if (model.availability !== 'Ready') {
    return model.adapters.length ? `${model.size} · ${t.adapterCount(model.adapters.length)}` : model.size;
  }
  if (model.providerCount) return model.providerLabel;
  return model.localCached ? t.local : t.network;
}

function createCatalogRow(model: ModelPageEntry, services: ModelsServices) {
  const ready = model.availability === 'Ready';
  const badge = ready ? null : createBadge({ children: model.availability, tone: model.tone });
  const props = (entry: ModelPageEntry) => ({
    icon: 'model' as const,
    title: entry.name,
    status: modelStatus(entry),
    href: services.hrefForModel(entry.id),
    onPress: () => services.selectModel(entry.id),
    trailing: badge?.element,
    data: { 'data-model-directory-row': entry.id },
  });
  const link = createListItem(props(model));
  const chatProps = (entry: ModelPageEntry) => ({
    label: t.askModel, accessibleLabel: t.chatWith(entry.name),
    onPress: () => services.askModel(entry.id),
    data: { 'data-model-ask': entry.id },
  });
  const chat = ready ? createButton(chatProps(model)) : null;
  // A model page is a link. Chat is a separate control so links still open in a new tab.
  const element = chat ? Row({
    wrap: false,
    children: [Grow({ children: link.element }), chat.element],
  }) : link.element;
  return {
    element,
    update(next: ModelPageEntry) {
      badge?.update({ children: next.availability, tone: next.tone });
      chat?.update(chatProps(next));
      link.update(props(next));
    },
  };
}

function createDirectory(scope: Scope, services: ModelsServices) {
  const readyList = List({ children: null });
  const catalogList = List({ children: null });
  const ready = Section({
    title: t.readySection, data: { 'data-models-catalog-section': true }, children: readyList,
  });
  const others = Section({
    title: t.unavailableSection, data: { 'data-models-unavailable-section': true }, children: catalogList,
  });
  const empty = Text({ variant: 'small', muted: true, children: t.noReady });
  const noModels = Text({ variant: 'small', muted: true, children: t.noModels });
  const notes = preferredDisclosure(scope, services.technicalDetails, {
    summary: t.details, data: { 'data-models-details': true },
    children: Text({ variant: 'small', children: t.catalogNote }),
  });
  const rows = (list: HTMLElement) => keyedList<ModelPageEntry>(
    list, (model) => model.id, (model) => createCatalogRow(model, services),
  );
  const readyRows = rows(readyList);
  const otherRows = rows(catalogList);
  scope.onCleanup(() => { readyRows.dispose(); otherRows.dispose(); });

  return {
    element: Stack({ gap: 'md', children: [noModels, empty, ready, others, notes] }),
    update(models: readonly ModelPageEntry[]) {
      const available = models.filter((model) => model.availability === 'Ready');
      const rest = models.filter((model) => model.availability !== 'Ready');
      readyRows.update(available);
      otherRows.update(rest);
      ready.hidden = available.length === 0;
      others.hidden = rest.length === 0;
      noModels.hidden = models.length > 0;
      empty.hidden = available.length > 0 || models.length === 0;
    },
  };
}

/** The directory updates as providers arrive without replacing focused links, buttons or open disclosures. */
export function ModelsPage({ services }: { readonly services: ModelsServices }, scope: Scope): HTMLElement {
  const bodySlot = createSlot();
  const directory = createDirectory(scope, services);
  const requestSection = createModelRequestSection(scope, services);
  const chatError = createNotice({ tone: 'error', children: null });
  let detailScope: Scope | null = null;
  let currentDetail: { modelId: string; version: string; technical: HTMLDetailsElement } | null = null;

  const element = Page({
    title: t.title,
    data: { 'data-route-page-content': 'models' },
    children: Stack({ gap: 'md', children: [chatError.element, bodySlot, requestSection.element] }),
  });

  const render = () => {
    const snap = services.getSnapshot();
    chatError.element.hidden = !snap.chatError;
    chatError.update({ tone: 'error', children: snap.chatError || null });
    requestSection.update({ requests: snap.requests, formError: snap.formError, services });
    requestSection.element.hidden = !!snap.selected;
    // Unrelated network updates must not interrupt keyboard navigation or the copy-link confirmation.
    const version = JSON.stringify(snap.selected);
    if (currentDetail?.version === version) return;
    detailScope?.dispose();
    detailScope = null;
    if (snap.selected) {
      detailScope = scope.child();
      const detail = ModelDetailSection(detailScope, { model: snap.selected, services });
      if (currentDetail?.modelId === snap.selected.id) detail.technical.open = currentDetail.technical.open;
      currentDetail = { modelId: snap.selected.id, version, technical: detail.technical };
      setChildren(bodySlot, detail.element);
      return;
    }
    currentDetail = null;
    if (snap.notFoundId) {
      setChildren(bodySlot, EmptyState({
        title: t.notFoundTitle,
        description: t.notFoundDescription(snap.notFoundId),
        action: Button({
          variant: 'quiet', label: t.backToDirectory,
          href: services.hrefForModel(null), onPress: () => services.selectModel(null),
        }),
        data: { 'data-model-not-found': snap.notFoundId },
      }));
      return;
    }
    directory.update(snap.models);
    setChildren(bodySlot, directory.element);
  };

  scope.subscribe(services.subscribe, render);
  render();
  return element;
}
