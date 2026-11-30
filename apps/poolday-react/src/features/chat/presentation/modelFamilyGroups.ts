import type { ChoiceGroup, ChoiceOption } from '@reploid/poolday-ui';

const usageGroups = new Map([
  ['demo', { label: 'Demo and chat', note: 'Quick demos and lightweight chat.' }],
  ['medium', { label: 'Medium models', note: 'General chat and running an agent harness.' }],
  ['large', { label: 'Large models', note: 'Coding and longer agent tasks. Choose a LoRA where available.' }],
]);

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
    open: selected === null ? index === 0 : rows.some(row => row.value === selected),
  }));
}
