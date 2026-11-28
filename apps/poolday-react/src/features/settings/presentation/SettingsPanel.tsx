import { useState, useSyncExternalStore } from 'react';
import { Button, Disclosure, List, Row, Section, SingleChoice, Stack, StatusLine, Toggle } from '@reploid/poolday-ui';
import type { AppearancePort, SettingCopy, SettingsServices, Store } from '../domain/services';
import { settingsStrings as t } from '../../../l10n/settings';
import { AppShortcuts, WebSearchSettings } from './sections/SettingsAdvancedSection';
import { CreditsSection } from './sections/SettingsCreditsSection';
import { LocalDataSection } from './sections/SettingsLocalDataSection';
import { StorageSection } from './sections/SettingsStorageSection';

const useStore = <T,>(store: Store<T>) => useSyncExternalStore(store.subscribe, store.getState);

/**
 * The Settings page: appearance, answer preference, storage and file sharing, this browser's data, credits, and
 * the advanced network answers, web search and app shortcuts. Every effect is the host's; this screen reports it.
 */
export function SettingsPanel({
  services,
  appearance,
}: {
  readonly services: SettingsServices;
  readonly appearance: AppearancePort;
}) {
  const snapshot = useStore(services.snapshot);
  // The Advanced disclosure opens when the answer preference's fix asks for Network answers.
  const [advanced, setAdvanced] = useState(false);
  const [networkFocus, setNetworkFocus] = useState(0);
  const [networkError, setNetworkError] = useState('');
  const { choices } = services;
  return (
    <Stack gap="xl" data={{ 'data-settings': true }}>
      <AppearanceSection appearance={appearance} setting={choices.appearance} />
      {snapshot.routePreference.supported && (
        <Section title={choices.answerPreference.label} help={choices.answerPreference.help} data={{ 'data-settings-routing': true }}>
          <SingleChoice
            layout="segmented"
            label={choices.answerPreference.label}
            labelHidden
            value={snapshot.routePreference.options.find((option) => option.checked)?.value ?? null}
            onChange={(value) => services.setRoutePreference(value)}
            options={snapshot.routePreference.options.map((option) => ({
              value: option.value,
              title: option.label,
              disabled: option.disabled,
              data: { 'data-route-preference': option.value },
            }))}
          />
          {snapshot.routePreference.reason && (
            <Row justify="between" gap="sm">
              <StatusLine data={{ 'data-route-preference-reason': true }}>{snapshot.routePreference.reason}</StatusLine>
              {snapshot.routePreference.fix && (
                <Button variant="quiet" label={snapshot.routePreference.fix.label} onPress={() => {
                  setAdvanced(true);
                  setNetworkFocus(value => value + 1);
                }} data={{ 'data-route-preference-fix': true }} />
              )}
            </Row>
          )}
        </Section>
      )}
      <StorageSection services={services} />
      {services.localData && <LocalDataSection port={services.localData} />}
      <CreditsSection account={services.creditAccount} setting={choices.spendingLimit} />
      <Section title={t.advanced}>
        <List>
          <Disclosure quiet open={advanced} onToggle={setAdvanced} summary={t.advancedSummary} data={{ 'data-settings-advanced': true }}>
            <Stack gap="md">
              {snapshot.remoteAnswers && (
                <Toggle
                  icon="peers"
                  title={choices.networkAnswers.label}
                  help={choices.networkAnswers.help}
                  focusSignal={networkFocus}
                  status={snapshot.remoteAnswers.status}
                  checked={snapshot.remoteAnswers.enabled}
                  onChange={(on) => {
                    setNetworkError('');
                    void services.setRemoteAnswersEnabled(on).catch((error: unknown) => setNetworkError(error instanceof Error ? error.message : String(error)));
                  }}
                  data={{ 'data-remote-permission-settings': true, 'data-remote-answers-toggle': true }}
                />
              )}
              {networkError && <StatusLine>{networkError}</StatusLine>}
              {services.webSearch && <WebSearchSettings port={services.webSearch} choices={choices} />}
              <AppShortcuts services={services} />
            </Stack>
          </Disclosure>
        </List>
      </Section>
    </Stack>
  );
}

function AppearanceSection({ appearance, setting }: { readonly appearance: AppearancePort; readonly setting: SettingCopy }) {
  const choice = useSyncExternalStore(appearance.subscribe, appearance.getChoice);
  return (
    <Section title={setting.label} help={setting.help} data={{ 'data-settings-appearance': true }}>
      <SingleChoice
        layout="segmented"
        label={setting.label}
        labelHidden
        value={choice}
        onChange={(value) => appearance.setChoice(value)}
        options={appearance.choices.map((value) => ({ value, title: t[value], data: { 'data-pool-theme-choice': value } }))}
      />
    </Section>
  );
}
