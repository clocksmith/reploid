import { Button, Disclosure, List, ListItem, Section, Sheet, SingleChoice, Stack, Text } from '@reploid/poolday-ui';
import type { ComposerView, ComputerChoice, ConversationCommands, ModelRow, ModelSection, SheetView } from '../domain/conversation';
import { conversation as t } from '../../../l10n/conversation';
import { AdapterChoices } from './AdapterChoices';
import { modelFamilyGroups } from './modelFamilyGroups';

type OpenSheet = Extract<SheetView, { readonly open: true }>;

function answerModelGroups(
  rows: readonly ModelRow[], sections: readonly ModelSection[], selected: string | null,
  onInspectProviders: (key: string) => void,
) {
  const families = modelFamilyGroups(rows.map(row => ({
    family: row.family, usageTier: row.usageTier,
    value: row.value,
    title: row.title,
    status: row.status,
    disabled: row.disabled,
    data: { 'data-model-choice': row.value, 'data-choice-key': row.key },
    ...(row.providers ? { action: { label: row.providers.label, icon: 'next' as const, onPress: () => onInspectProviders(row.value), data: { 'data-inspect-model-providers': row.value } } } : {}),
  })), selected);
  const emptyGroups = sections.filter(section => section.empty).map(section => ({ ...section, options: [] }));
  return [...families, ...emptyGroups];
}

/**
 * "Answer on": one computer and one model, judged together. A computer tap applies at once and keeps the sheet
 * open on that computer; models with adapters stay open for the adapter choice.
 * The reason the selection cannot answer sits at the start of the footer and the primary says what it does.
 */
export function AnswerOnSheet({
  sheet,
  commands,
  onInspectProviders,
  presentation = 'modal',
  localDownloadLabel,
  routeAlternatives = [],
}: {
  /** `inline` shows the sheet in the page flow, for the design page. */
  readonly presentation?: 'modal' | 'inline';
  readonly sheet: SheetView;
  readonly commands: ConversationCommands;
  /** Opens the computers serving one model (Computers, narrowed to them). */
  readonly onInspectProviders: (key: string) => void;
  readonly localDownloadLabel?: string | undefined;
  readonly routeAlternatives?: ComposerView['routeAlternatives'];
}) {
  const open = sheet.open ? (sheet as OpenSheet) : null;
  const sections = open?.sections ?? [];
  const rows = sections.flatMap(section => section.rows);
  const selectedRow = rows.find(row => row.checked);
  const selected = selectedRow?.value ?? null;
  const groups = answerModelGroups(rows, sections, selected, onInspectProviders);
  return (
    <Sheet
      title={open?.title ?? ''}
      open={!!open}
      onClose={commands.closeSheet}
      closeLabel={t.close}
      presentation={presentation}
      tall
      footerStatus={open?.outcome.issue ? <Text as="span" variant="small" muted data={{ 'data-next-model-status': true }}>{open.outcome.issue}</Text> : undefined}
      headingData={{ 'data-picker-title': true }}
      closeData={{ 'data-model-picker-close': true }}
      data={{ 'data-model-picker': true }}
      footer={
        <Button
          variant="primary"
          label={open?.outcome.label ?? ''}
          onPress={open && !open.outcome.disabled ? commands.runSheetAction : undefined}
          data={{ 'data-change-model': true, 'data-answer-action': open?.outcome.action ?? '' }}
        />
      }
    >
      {open && (
        <Stack gap="md">
          <Section title={t.sheet.computer} note={<Text as="span" variant="small" muted data={{ 'data-sheet-disclosure': true }}>{open.disclosure}</Text>}>
            <SingleChoice<ComputerChoice>
              label={t.sheet.computer}
              labelHidden
              density="compact"
              value={open.computers.find((computer) => computer.checked)?.choice ?? null}
              onChange={(choice) => commands.pickComputer(choice)}
              options={open.computers.map((computer) => ({
                value: computer.choice,
                title: computer.title,
                status: computer.outputTokens ? <>
                  {computer.status}{' · '}
                  <Text as="span" variant="caption" data={{ 'data-computer-token-counts': true }}>{t.sheet.tokenCounts(computer.outputTokens.consumed, computer.outputTokens.provided)}</Text>
                </> : computer.status,
                disabled: computer.disabled,
                data: { 'data-execution-choice': computer.choice },
              }))}
              data={{ 'data-execution-location': true }}
            />
          </Section>
          <Section title={t.sheet.model} note={open.threadNote ? <Text as="span" variant="small" muted data={{ 'data-picker-thread-note': true }}>{t.sheet.threadNote}</Text> : undefined}>
            <SingleChoice<string>
              label={t.sheet.model}
              labelHidden
              density="compact"
              value={selected}
              onChange={(value, input) => {
                const row = rows.find(item => item.value === value);
                commands.pickModel(value, row?.adapterOptions?.length ? { browsing: true } : input);
              }}
              onCommit={(value) => (value === selectedRow?.value ? commands.commitSheet() : commands.pickModel(value))}
              groups={groups}
              autoFocusChecked={presentation !== 'inline'}
              data={{ 'data-next-model': true }}
            />
            {localDownloadLabel && open.outcome.action !== 'download' && (
              <Button variant="quiet" label={localDownloadLabel} hasPopup="dialog" onPress={commands.downloadLocal} data={{ 'data-optional-download': true }} />
            )}
          </Section>
          <AdapterChoices options={selectedRow?.adapterOptions} value={open.selectedKey}
            disabled={selectedRow?.disabled} onChange={(value) => commands.pickModel(value, { browsing: true })} />
          {routeAlternatives.length > 0 && (
            <Section title={t.alternativesHeading} data={{ 'data-route-alternatives': true }}>
              <List>
                {routeAlternatives.map((offer) => (
                  <ListItem key={offer.key} title={offer.title} status={offer.reads} onPress={() => commands.takeRouteAlternative(offer.key)} data={{ 'data-route-alternative': offer.key }} />
                ))}
              </List>
            </Section>
          )}
          <Disclosure summary={t.sheet.details} onToggle={commands.setSheetDetails} data={{ 'data-model-details': true }}>
            {open.computers.some(computer => computer.checked && computer.choice === 'network') && (
              <Text variant="small" muted data={{ 'data-shared-answer-time-limit': true }}>{t.sharedAnswerTimeLimit}</Text>
            )}
            {open.adapter && (
              <Stack gap="xs" data={{ 'data-model-adapter-details': true }}>
                <Text variant="small">{open.adapter.title}</Text>
                <Text variant="small" data={{ 'data-adapter-purpose': true }}>
                  {open.adapter.purpose}
                </Text>
                <Text variant="small" data={{ 'data-adapter-evidence': true, 'data-evidence-status': open.adapter.evidenceStatus }}>
                  {open.adapter.evidence}
                </Text>
                <Text variant="small" data={{ 'data-adapter-availability': true }}>
                  {open.adapter.availability}
                </Text>
                <Text variant="caption" muted>
                  {open.adapter.identities}
                </Text>
              </Stack>
            )}
            {open.facts !== '' && (
              <Text variant="small" muted data={{ 'data-model-facts': true }}>
                {open.facts}
              </Text>
            )}
            {open.localFit !== '' && (
              <Text variant="small" muted data={{ 'data-local-fit': true }}>
                {open.localFit}
              </Text>
            )}
            <Stack gap="xs" data={{ 'data-model-providers': true }}>
              {open.routes.length > 1 || (open.routes.length === 1 && open.routes[0]?.selectionId !== open.selectedKey) ? (
                <SingleChoice<string>
                  label={t.sheet.routes}
                  value={open.selectedKey}
                  onChange={(value) => commands.pickModel(value)}
                  options={open.routes.map((route) => ({ value: route.selectionId, title: route.type, status: route.status, data: { 'data-model-route-choice': route.selectionId } }))}
                />
              ) : (
                open.routes.map((route) => (
                  <Text key={route.selectionId} variant="small" muted data={{ 'data-model-route': route.selectionId }}>
                    {`${route.type} · ${route.status}`}
                  </Text>
                ))
              )}
              <Button variant="quiet" label={t.sheet.adapterGuide} href={open.adapterGuide} external data={{ 'data-adapter-guide': true }} />
            </Stack>
          </Disclosure>
        </Stack>
      )}
    </Sheet>
  );
}
