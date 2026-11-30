import type { ChoiceGroup, ChoiceOption } from '@reploid/poolday-ui';

export function modelFamilyGroups(
  options: ReadonlyArray<ChoiceOption<string> & { readonly family?: string | undefined }>,
  selected: string | null,
): ReadonlyArray<ChoiceGroup<string>> {
  const families = new Map<string, ChoiceOption<string>[]>();
  for (const { family = 'Other models', ...option } of options) {
    const rows = families.get(family) ?? [];
    rows.push(option);
    families.set(family, rows);
  }
  return [...families].map(([label, rows], index) => ({
    id: `family:${label}`,
    label,
    options: rows,
    folded: families.size > 1,
    open: selected === null ? index === 0 : rows.some(row => row.value === selected),
  }));
}
