import { preferredDisclosure } from '@reploid/poolday-ui';
import { strings } from '../../../l10n/strings';
import type { Scope } from '@reploid/poolday-dom';
import {
  Badge,
  Button,
  createButton,
  Facts,
  List,
  ListItem,
  Notice,
  Row,
  Section,
  Stack,
  Text,
} from '@reploid/poolday-ui';
import { modelsStrings as t } from '../../../l10n/models';
import type { ModelPageEntry, ModelsServices } from '../domain/models';

function buildCopyButton(scope: Scope, model: ModelPageEntry, services: ModelsServices): HTMLElement {
  let resetTimer: ReturnType<typeof setTimeout> | null = null;
  const clearReset = () => {
    if (resetTimer !== null) {
      clearTimeout(resetTimer);
      resetTimer = null;
    }
  };
  scope.onCleanup(clearReset);

  const onCopy = () => {
    void services.copyLink(model.id).then((copied) => {
      if (!copied || scope.disposed) return;
      clearReset();
      btn.update({ variant: 'quiet', icon: 'check', label: t.linkCopied, onPress: onCopy, data: { 'data-model-copy-link': model.id } });
      resetTimer = setTimeout(() => {
        resetTimer = null;
        if (!scope.disposed) {
          btn.update({ variant: 'quiet', icon: 'link', label: t.copyLink, onPress: onCopy, data: { 'data-model-copy-link': model.id } });
        }
      }, 2000);
    });
  };
  const btn = createButton({ variant: 'quiet', icon: 'link', label: t.copyLink, onPress: onCopy, data: { 'data-model-copy-link': model.id } });
  return btn.element;
}

function buildActionRow(scope: Scope, model: ModelPageEntry, services: ModelsServices): HTMLElement {
  return Row({
    gap: 'sm',
    children: [
      Button({
        variant: 'primary',
        size: 'action',
        label: t.askModel,
        onPress: () => services.askModel(model.id),
        data: { 'data-model-ask': model.id },
      }),
      Button({
        variant: 'quiet',
        label: t.shareModel,
        onPress: () => services.shareModel(model.id),
        data: { 'data-model-share': model.id },
      }),
      buildCopyButton(scope, model, services),
      Button({
        variant: 'quiet',
        label: model.voted ? t.votedModel : t.voteModel,
        onPress: () => services.toggleVote(model.voteKey),
        data: { 'data-model-vote': model.id },
      }),
    ],
  });
}

function buildCheckpointFacts(model: ModelPageEntry): HTMLElement {
  return Facts({
    items: [
      [t.facts.availability, model.availability],
      [t.facts.providers, model.providerLabel],
      [t.facts.localCache, model.localCached ? t.cachedHere : t.notCachedHere],
      [t.facts.size, model.size],
      [t.facts.executionModes, model.executionModes],
      [t.facts.declaredContext, model.declaredContext],
      [t.facts.expectedLatency, model.expectedLatency],
      [t.facts.qualityEvidence, model.qualityEvidence],
    ],
  });
}

function buildAdaptersSection(model: ModelPageEntry, services: ModelsServices): HTMLElement {
  const items = model.adapters.length > 0
    ? model.adapters.map((adapter) =>
      ListItem({
        title: adapter.name,
        status: adapter.purpose,
        trailing: Row({
          gap: 'xs',
          children: [
            Badge({ tone: adapter.hasReceipt ? 'ready' : 'neutral', children: adapter.evaluationLabel }),
            Button({
              variant: 'quiet',
              label: t.askWithAdapter,
              onPress: () => services.askModel(model.id, adapter.id),
              data: { 'data-model-ask-adapter': adapter.id },
            }),
          ],
        }),
        data: { 'data-model-adapter': adapter.id },
      }),
    )
    : ListItem({ title: t.noAdapters });
  return Section({
    title: t.adaptersSection,
    children: List({ children: items }),
  });
}

/** Permanent per-checkpoint page (/models/<modelId>) showing identity, availability, disclosure, and evidence. */
export function ModelDetailSection(
  scope: Scope,
  { model, services }: { readonly model: ModelPageEntry; readonly services: ModelsServices },
): { element: HTMLElement; technical: HTMLDetailsElement } {
  const technical = preferredDisclosure(scope, services.technicalDetails, {
    quiet: true,
    summary: strings.common.technicalDetails,
    children: Facts({ items: [
      [t.facts.id, Text({ as: 'code', variant: 'small', mono: true, children: model.id })],
      [t.facts.identity, Text({ as: 'code', variant: 'small', mono: true, children: model.identity })],
      [t.facts.quantization, model.quantization],
      [t.facts.runtime, model.runtime],
      ...(model.providers.length ? [[t.facts.providers, model.providers.join(', ')] as const] : []),
      ...model.adapters.map(adapter => [adapter.name, adapter.identity] as const),
    ] }),
  });
  const element = Stack({
    gap: 'md',
    data: { 'data-model-detail': model.id },
    children: [
      Row({
        justify: 'between',
        children: [
          Button({
            variant: 'quiet',
            icon: 'back',
            label: t.backToDirectory,
            href: services.hrefForModel(null),
            onPress: () => services.selectModel(null),
            data: { 'data-models-back': true },
          }),
          Badge({ tone: model.tone, children: model.availability, data: { 'data-model-availability': model.availability } }),
        ],
      }),
      Text({ variant: 'heading', as: 'h2', children: model.name }),
      buildActionRow(scope, model, services),
      Notice({ tone: 'neutral', children: model.disclosure, data: { 'data-model-disclosure': true } }),
      Section({
        title: t.checkpointSection,
        children: buildCheckpointFacts(model),
      }),
      buildAdaptersSection(model, services),
      technical,
    ],
  });
  return { element, technical };
}
