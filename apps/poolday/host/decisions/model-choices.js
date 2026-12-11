/**
 * The model list of the "Answer on" sheet. Each base artifact has one row and
 * owns its adapter choices. Selection and execution stay with the caller.
 */
import {
  modelVariants, modelFamilies, modelChoiceGroups, modelVariantLabel, modelSelectionLabel, modelFacts, modelServingComputers, modelExecutionState,
  choiceStatus, availabilityLabel, computerCountLabel, ownGroup
} from '../../ui/components/model-select.js';
import { featuredChatModelRank, modelKey } from './model-state.js';


const FINDING = 'Finding computers…';
const unavailableSection = section => /unavailable$/.test(section.id);

const readyForLocation = (model, readinessLocation, defaultLocation) => readinessLocation !== null
  && modelExecutionState(model, readinessLocation ?? defaultLocation).status === 'ready';

const featuredOrder = model => { const rank = featuredChatModelRank(model); return rank < 0 ? Number.MAX_SAFE_INTEGER : rank; };

export const modelFamilyLabel = model => model.family || 'Other models';

export function adapterOptionLabel(model) {
  const adapter = model.adapters?.[0];
  if (!adapter) return 'No adapter';
  const title = adapter.name || adapter.id;
  return title.startsWith(model.name + ' ') ? title.slice(model.name.length + 1) : title;
}

/**
 * While computers are still being found, a model listed as unavailable only because no computer has advertised it
 * yet moves to the public network section, where its computer will list it. The sections keep their order.
 */
function stillFinding(sections) {
  const waiting = sections.filter(unavailableSection).flatMap(section => section.models);
  if (!waiting.length) return { sections, finding: new Set() };
  const shared = { id: 'shared', label: 'Public network', models: [] };
  const moved = sections.some(section => section.id === 'shared') ? sections : [shared, ...sections];
  return {
    sections: moved.filter(section => !unavailableSection(section))
      .map(section => section.id === 'shared' ? { ...section, models: [...section.models, ...waiting] } : section),
    finding: new Set(waiting)
  };
}

/**
 * `value` is the selected selection id. Options mirror bindModelChoices.update: `grouped`, `preferNetwork`,
 * `variants`, `compact`, `location`, `describe(model)` returning { status, facts, note }, and `keep`, which maps group
 * ids to the line an empty group shows. `inspectable` marks that a row can open the computers serving it.
 * `discovering` says computers are still being found: a model no computer has advertised yet is listed under the
 * public network as "Finding computers…", not under Unavailable, until the bounded discovery wait is over. It
 * changes only how the row reads; what can be chosen and sent is unchanged.
 */
export function projectModelChoices(models, { value = null, grouped = false, preferNetwork = true, variants = false, describe = null,
  compact = false, location = 'auto', readinessLocation, keep = {}, inspectable = false, disabled = false, discovering = false } = {}) {
  const entries = variants ? modelVariants(models, { value, preferNetwork })
    : models.map(model => ({ key: modelKey(model), model, ids: [modelKey(model)], value: modelKey(model) }));
  const families = variants ? modelFamilies(entries)
    : entries.map(entry => ({ base: entry, adapters: [], members: [entry], lead: entry.model }));
  const byLead = new Map(families.map(family => [family.lead, family]));
  // Featured models lead their section; the rest keep catalog order (a stable sort).
  const leads = families.map(family => family.lead).sort((a, b) => featuredOrder(a) - featuredOrder(b));
  const listed = grouped ? modelChoiceGroups(leads, { preferNetwork, location, keep: Object.keys(keep) })
    : [{ id: 'all', label: '', models: leads }];
  const searching = grouped && discovering && location !== 'local';
  const { sections, finding } = searching ? stillFinding(listed) : { sections: listed, finding: new Set() };
  function adapterChoice(member) {
    const route = member.routes?.find(candidate => modelKey(candidate) === member.value) || member.model;
    const waiting = searching && ownGroup(route, preferNetwork, location) === 'unavailable';
    return { value: member.value, title: adapterOptionLabel(route),
      status: waiting ? FINDING : describe?.(route)?.status ?? availabilityLabel(route) };
  }
  return sections.map(section => {
    // Models nobody can run right now stay listed, folded under their count, so the usable ones lead.
    const folded = grouped && /unavailable$/.test(section.id);
    const rows = section.models.map(function modelRow(lead) {
      const family = byLead.get(lead), entry = family.base;
      const hasAdapters = !!(family.adapters.length || entry.model.adapters?.length);
      const model = entry.routes?.find(route => modelKey(route) === entry.value) || entry.model;
      const described = describe?.(model) || {};
      const statusGroup = ownGroup(model, preferNetwork, location);
      const status = finding.has(lead) ? FINDING : described.status ?? (grouped ? choiceStatus(model, statusGroup, !inspectable) : availabilityLabel(model));
      const count = statusGroup === 'shared' && !model.fleet ? modelServingComputers(model) : 0;
      return {
        key: entry.key, value: entry.value, ids: entry.ids,
        family: modelFamilyLabel(model), usageTier: model.usageTier, featured: featuredChatModelRank(model) >= 0,
        title: hasAdapters ? model.name : variants ? modelVariantLabel(model) : modelSelectionLabel(model),
        readyNow: readyForLocation(model, readinessLocation, location),
        status: inspectable && count ? `${status} · ${computerCountLabel(count)}` : status,
        facts: compact ? '' : described.facts ?? modelFacts(model),
        note: compact ? '' : described.note || '',
        checked: family.members.some(member => member.ids.includes(value)),
        adapterOptions: hasAdapters ? family.members.map(adapterChoice) : [],
        disabled,
        // The computers serving this whole model, when there are any to show.
        providers: inspectable && count ? { count, label: `View ${computerCountLabel(count)} serving ${modelVariantLabel(model)}` } : null
      };
    });
    return {
      id: section.id,
      label: folded ? `${section.label} · ${section.models.length}` : section.label,
      folded,
      // Never fold away the current choice, and never leave the list looking empty.
      open: !folded || sections.length === 1 || rows.some(row => row.checked),
      empty: rows.length ? '' : keep[section.id] || '',
      rows
    };
  });
}
