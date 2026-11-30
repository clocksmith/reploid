import { SingleChoice } from '@reploid/poolday-ui';
import { conversation as t } from '../../../l10n/conversation';

export function AdapterChoices({ options, value, disabled, onChange, download = false }: {
  readonly options: ReadonlyArray<{ readonly value: string; readonly title: string; readonly status?: string }> | undefined;
  readonly value: string | null;
  readonly disabled?: boolean | undefined;
  readonly onChange: (value: string) => void;
  readonly download?: boolean;
}) {
  if (!options?.length) return null;
  const prefix = download ? 'download' : 'model';
  return (
    <SingleChoice<string>
      label={t.sheet.adapter}
      value={value}
      onChange={onChange}
      options={options.map(option => ({
        ...option, disabled: !!disabled, data: { [download ? 'data-download-adapter-choice' : 'data-adapter-choice']: option.value },
      }))}
      data={{ [`data-${prefix}-adapters`]: true }}
    />
  );
}
