// Featured first choices (owner, 2026-12-11): "Inkling 2 Mini and Qwen 4 35B-A3B should be Reploid's featured first
// choices. For an unqualified chat request, choose a ready featured provider. Keep both models visible in the picker
// so users can choose explicitly." The families live in shared/config/work-profile.json `featuredChatModelFamilies`.
import { expect, it } from 'vitest';
import profile from '../../shared/config/work-profile.json' with { type: 'json' };
import catalog from '../../shared/config/chat-models.json' with { type: 'json' };
import { featuredRank, selectAvailableChatModel } from '../../apps/poolday/host/chat-view.js';
import { FEATURED_CHAT_MODEL_FAMILIES, isFeaturedChatModel } from '../../apps/poolday/host/decisions/model-state.js';
import { projectModelChoices } from '../../apps/poolday/host/decisions/model-choices.js';

const families = profile.featuredChatModelFamilies;
const ready = model => ({ ...model, availability: 'ready', networkAvailability: 'ready' });
const small = { id: 'qwen-3-5-0-8b-q4k-ef16-af32-vf16', name: 'Qwen 3.5 0.8B', usageTier: 'demo', adapters: [] };
const inkling = { id: 'inkling-2-mini-text-bf16-af32', name: 'Inkling 2 Mini', usageTier: 'large', adapters: [] };
const qwen4 = { id: 'qwen-4-35b-a3b-text-q4k-ehf16-af32', name: 'Qwen 4 35B A3B', usageTier: 'large', adapters: [] };
const pick = (models, location = 'network') => selectAvailableChatModel(models, profile.chatModelPreference, location, families)?.id;

it('names both featured families once, and the catalog lists a build of each', () => {
  expect(FEATURED_CHAT_MODEL_FAMILIES).toEqual(['inkling-2-mini', 'qwen-4-35b-a3b']);
  for (const family of families) expect(catalog.some(model => featuredRank(model, [family]) === 0)).toBe(true);
});

it('counts every precision build of a featured family, and nothing that only shares a prefix', () => {
  expect(isFeaturedChatModel({ id: 'inkling-2-mini-text-bf16-af16' })).toBe(true);
  expect(isFeaturedChatModel({ id: 'qwen-4-35b-a3b-text-q4k-ehf16-af16' })).toBe(true);
  expect(isFeaturedChatModel({ id: 'inkling-2-mini2-text' })).toBe(false);
  expect(isFeaturedChatModel({ id: 'qwen-3-5-2b-q4k-ef16-af32' })).toBe(false);
});

it('chooses a ready featured model ahead of the preference order, Inkling first when both are ready', () => {
  expect(pick([ready(small), inkling, ready(qwen4)])).toBe(qwen4.id);
  expect(pick([ready(small), ready(qwen4), ready(inkling)])).toBe(inkling.id);
  expect(pick([ready(small), { ...ready(inkling), id: 'inkling-2-mini-text-bf16-af16' }], 'auto')).toBe('inkling-2-mini-text-bf16-af16');
});

it('falls back to the existing choice when no featured model is ready', () => {
  const busy = model => ({ ...model, availability: 'busy', networkAvailability: 'busy' });
  expect(pick([ready(small), inkling, busy(qwen4)])).toBe(small.id);
  expect(pick([busy(small), busy(qwen4)])).toBe(selectAvailableChatModel([busy(small), busy(qwen4)], profile.chatModelPreference, 'network')?.id);
  // An adapter variant or split route of a featured model is not an unqualified first choice.
  expect(pick([ready(small), { ...ready(inkling), adapters: [{ identity: 'x' }] }, { ...ready(qwen4), partition: { planId: 'p' } }])).toBe(small.id);
  // On this computer, only a featured model loaded here counts.
  expect(pick([{ ...small, localCached: true }, ready(inkling)], 'local')).toBe(small.id);
  expect(pick([{ ...small, localCached: true }, { ...inkling, localReady: true }], 'local')).toBe(inkling.id);
});

it('lists both featured models first in the picker, flagged, whether or not they are ready', () => {
  const rows = projectModelChoices([ready(small), inkling, qwen4]).flatMap(section => section.rows);
  expect(rows.map(row => [row.value, row.featured])).toEqual([[inkling.id, true], [qwen4.id, true], [small.id, false]]);
  const grouped = projectModelChoices([ready(small), inkling, ready(qwen4)], { grouped: true });
  expect(grouped[0].rows.map(row => row.value)).toEqual([qwen4.id, small.id]);
  expect(grouped.flatMap(section => section.rows).map(row => row.value)).toContain(inkling.id);
});
