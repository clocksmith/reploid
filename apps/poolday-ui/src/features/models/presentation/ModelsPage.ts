import { createSlot, setChildren, type Scope } from '@reploid/poolday-dom';
import {
  Badge,
  Button,
  EmptyState,
  List,
  ListItem,
  Page,
  Section,
  Stack,
} from '@reploid/poolday-ui';
import { modelsStrings as t } from '../../../l10n/models';
import type { ModelPageEntry, ModelsServices } from '../domain/models';
import { ModelDetailSection } from './ModelDetailSection';
import { createModelRequestSection } from './ModelRequestSection';

function catalogRow(model: ModelPageEntry, services: ModelsServices): HTMLElement {
  const providerInfo = model.providerCount > 0 ? `${model.providerCount} ready` : t.noProviders;
  return ListItem({
    icon: 'model',
    title: model.name,
    status: `${model.size} · ${model.executionModes} · ${providerInfo} · ${model.qualityEvidence}`,
    href: services.hrefForModel(model.id),
    onPress: () => services.selectModel(model.id),
    trailing: Badge({ tone: model.tone, children: model.availability }),
    data: { 'data-model-directory-row': model.id },
  });
}

function directorySection(models: ReadonlyArray<ModelPageEntry>, services: ModelsServices): HTMLElement {
  const listContent = models.length > 0
    ? models.map((model) => catalogRow(model, services))
    : ListItem({ title: t.noModels });
  return Section({
    title: t.catalogSection,
    note: t.catalogNote,
    data: { 'data-models-catalog-section': true },
    children: List({ children: listContent }),
  });
}

/**
 * The permanent model directory (/models and /models/:id): lists exact catalog checkpoints,
 * live readiness/providers, honest unmeasured/unqualified labels, and local Hugging Face requests.
 */
export function ModelsPage({ services }: { readonly services: ModelsServices }, scope: Scope): HTMLElement {
  const bodySlot = createSlot();
  const requestSection = createModelRequestSection(scope, services);
  let detailScope: Scope | null = null;

  const element = Page({
    title: t.title,
    description: t.description,
    data: { 'data-route-page-content': 'models' },
    children: Stack({ gap: 'md', children: [bodySlot, requestSection.element] }),
  });

  const render = () => {
    const snap = services.getSnapshot();
    detailScope?.dispose();
    detailScope = scope.child();
    requestSection.update({ requests: snap.requests, formError: snap.formError, services });
    if (snap.selected) {
      requestSection.element.hidden = true;
      setChildren(bodySlot, ModelDetailSection(detailScope, { model: snap.selected, services }));
      return;
    }
    if (snap.notFoundId) {
      requestSection.element.hidden = false;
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
    requestSection.element.hidden = false;
    setChildren(bodySlot, directorySection(snap.models, services));
  };

  scope.subscribe(services.subscribe, render);
  render();
  return element;
}
