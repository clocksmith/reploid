import type { Scope } from '@reploid/poolday-dom';
import {
  Badge,
  Button,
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

function buildActionRow(model: ModelPageEntry, services: ModelsServices): HTMLElement {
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
  const providerSummary = model.providers.length > 0
    ? `${model.providerCount} (${model.providers.join(', ')})`
    : t.noProviders;
  return Facts({
    items: [
      [t.facts.id, Text({ as: 'code', variant: 'small', mono: true, children: model.id })],
      [t.facts.identity, Text({ as: 'code', variant: 'small', mono: true, children: model.identity })],
      [t.facts.availability, model.availability],
      [t.facts.providers, providerSummary],
      [t.facts.localCache, model.localCached ? t.cachedHere : t.notCachedHere],
      [t.facts.quantization, `${model.quantization} · ${model.size}`],
      [t.facts.runtime, model.runtime],
      [t.facts.executionModes, model.executionModes],
      [t.facts.declaredContext, model.declaredContext],
      [t.facts.expectedLatency, model.expectedLatency],
      [t.facts.qualityEvidence, model.qualityEvidence],
    ],
  });
}

function buildAdaptersSection(model: ModelPageEntry): HTMLElement {
  const items = model.adapters.length > 0
    ? model.adapters.map((adapter) =>
      ListItem({
        title: adapter.name,
        status: `${adapter.purpose} · ${adapter.identity}`,
        trailing: Badge({ tone: adapter.hasReceipt ? 'ready' : 'neutral', children: adapter.evaluationLabel }),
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
  _scope: Scope,
  { model, services }: { readonly model: ModelPageEntry; readonly services: ModelsServices },
): HTMLElement {
  return Stack({
    gap: 'md',
    data: { 'data-model-detail': model.id },
    children: [
      Row({
        justify: 'between',
        children: [
          Button({
            variant: 'quiet',
            label: t.backToDirectory,
            href: services.hrefForModel(null),
            onPress: () => services.selectModel(null),
            data: { 'data-models-back': true },
          }),
          Badge({ tone: model.tone, children: model.availability, data: { 'data-model-availability': model.availability } }),
        ],
      }),
      Text({ variant: 'heading', as: 'h2', children: model.name }),
      buildActionRow(model, services),
      Notice({ tone: 'neutral', children: model.disclosure, data: { 'data-model-disclosure': true } }),
      Section({
        title: t.checkpointSection,
        children: buildCheckpointFacts(model),
      }),
      buildAdaptersSection(model),
    ],
  });
}
