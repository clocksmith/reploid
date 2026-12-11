import type { ChoiceGroup, ChoiceOption } from '@reploid/poolday-ui';
import { conversation as t } from '../../../l10n/conversation';

const usageGroups = new Map(Object.entries(t.sheet.usage));

type FamilyOption = ChoiceOption<string> & {
  readonly family?: string | undefined; readonly usageTier?: string | undefined;
  readonly readyNow?: boolean | undefined; readonly featured?: boolean | undefined;
};

/**
 * Ready models of any size lead, then the featured models that are not ready yet (always open, so both can be
 * picked explicitly), then the size or family drawers. Rows keep the order the projection gave them.
 */
export function modelFamilyGroups(
  options: ReadonlyArray<FamilyOption>,
  selected: string | null,
): ReadonlyArray<ChoiceGroup<string>> {
  const groups = new Map<string, ChoiceOption<string>[]>([...usageGroups.keys()].map(key => [key, []]));
  const ready: ChoiceOption<string>[] = [], featured: ChoiceOption<string>[] = [];
  for (const { family = 'Other models', usageTier, readyNow, featured: isFeatured, ...option } of options) {
    if (readyNow) { ready.push(option); continue; }
    if (isFeatured) { featured.push(option); continue; }
    const key = usageTier && usageGroups.has(usageTier) ? usageTier : family;
    const rows = groups.get(key) ?? [];
    rows.push(option);
    groups.set(key, rows);
  }
  const populated = [...groups].filter(([, rows]) => rows.length > 0);
  const families = populated.map(([key, rows], index) => ({
    id: `family:${key}`,
    ...(usageGroups.get(key) ?? { label: key }),
    options: rows,
    folded: ready.length > 0 || populated.length > 1,
    open: (!ready.length && (usageGroups.has(key) || (selected === null && index === 0))) || rows.some(row => row.value === selected),
  }));
  return [
    ...(ready.length ? [{ id: 'ready', label: t.sheet.readyModels, options: ready, folded: false, open: true }] : []),
    ...(featured.length ? [{ id: 'featured', ...t.sheet.featuredModels, options: featured, folded: false, open: true }] : []),
    ...families,
  ];
}
