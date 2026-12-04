import type { ChoiceGroup, ChoiceOption } from '@reploid/poolday-ui';
import { conversation as t } from '../../../l10n/conversation';

const usageGroups = new Map(Object.entries(t.sheet.usage));

export function modelFamilyGroups(
  options: ReadonlyArray<ChoiceOption<string> & { readonly family?: string | undefined; readonly usageTier?: string | undefined }>,
  selected: string | null,
): ReadonlyArray<ChoiceGroup<string>> {
  const groups = new Map<string, ChoiceOption<string>[]>([...usageGroups.keys()].map(key => [key, []]));
  for (const { family = 'Other models', usageTier, ...option } of options) {
    const key = usageTier && usageGroups.has(usageTier) ? usageTier : family;
    const rows = groups.get(key) ?? [];
    rows.push(option);
    groups.set(key, rows);
  }
  const populated = [...groups].filter(([, rows]) => rows.length > 0);
  return populated.map(([key, rows], index) => ({
    id: `family:${key}`,
    ...(usageGroups.get(key) ?? { label: key }),
    options: rows,
    folded: populated.length > 1,
    open: usageGroups.has(key) || (selected === null && index === 0) || rows.some(row => row.value === selected),
  }));
}
