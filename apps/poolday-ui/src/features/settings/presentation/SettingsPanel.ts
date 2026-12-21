import { preferredDisclosure } from '@reploid/poolday-ui';
import { strings } from '../../../l10n/strings';
import { createSlot, setChildren, type DomChild, type Scope } from '@reploid/poolday-dom';
import {
  Facts,
  List,
  Row,
  Section,
  Stack,
  Text,
  createButton,
  createDisclosure,
  createSingleChoice,
  createStatusLine,
  createStoreBinding,
  createToggle,
  errorMessage,
  type ControlHandle,
} from '@reploid/poolday-ui';
import { settingsStrings as t } from '../../../l10n/settings';
import type {
  Appearance,
  BuildRecord,
  AppearancePort,
  SettingCopy,
  SettingsServices,
  SettingsSnapshot,
} from '../domain/services';
import { createBrowserSearchSettings, createWebSearchSettings } from './sections/SettingsAdvancedSection';
import { createAnswererSection } from './sections/SettingsAnswererSection';
import { createCreditsSection } from './sections/SettingsCreditsSection';
import { createLocalDataSection } from './sections/SettingsLocalDataSection';
import { createStorageSection } from './sections/SettingsStorageSection';

export type SettingsPanelProps = {
  readonly services: SettingsServices;
  readonly appearance: AppearancePort;
};

function createAppearanceSection(scope: Scope, initialAppearance: AppearancePort, initialSetting: SettingCopy, displayControls: DomChild) {
  let appearance = initialAppearance;
  let setting = initialSetting;
  const choice = createSingleChoice<Appearance>({ layout: 'segmented', label: setting.label, value: appearance.getChoice(), onChange: (v) => appearance.setChoice(v), options: [] });
  const sync = (): void => {
    choice.update({
      layout: 'segmented',
      label: setting.label,
      value: appearance.getChoice(),
      onChange: (value) => appearance.setChoice(value),
      options: appearance.choices.map((value) => ({ value, title: t[value], data: { 'data-pool-theme-choice': value } })),
    });
  };
  const bindAppearance = createStoreBinding(scope, sync);
  bindAppearance(appearance);
  const element = Section({ title: setting.label, help: setting.help, data: { 'data-settings-appearance': true }, children: Stack({ gap: 'sm', children: [choice.element, displayControls] }) });
  return { element, update(nextAppearance: AppearancePort, nextSetting: SettingCopy) { appearance = nextAppearance; setting = nextSetting; bindAppearance(nextAppearance); sync(); } };
}

function createRoutingSection(services: SettingsServices, onFix: () => void) {
  const routeChoice = createSingleChoice<string>({ layout: 'segmented', label: services.choices.answerPreference.label, value: null, onChange: (v) => services.setRoutePreference(v), options: [] });
  const reasonLine = createStatusLine({ data: { 'data-route-preference-reason': true }, children: '' });
  const fixBtn = createButton({ variant: 'quiet', label: '', onPress: onFix, data: { 'data-route-preference-fix': true } });
  const fixSlot = createSlot();
  const reasonRow = Row({ justify: 'between', gap: 'sm', children: [reasonLine.element, fixSlot] });
  const reasonSlot = createSlot();
  const section = Section({ title: services.choices.answerPreference.label, help: services.choices.answerPreference.help, data: { 'data-settings-routing': true }, children: [routeChoice.element, reasonSlot] });
  const slot = createSlot();

  const update = (nextServices: SettingsServices, snapshot: SettingsSnapshot): void => {
    if (!snapshot.routePreference.supported) { setChildren(slot); return; }
    routeChoice.update({
      layout: 'segmented',
      label: nextServices.choices.answerPreference.label,
      value: snapshot.routePreference.options.find((option) => option.checked)?.value ?? null,
      onChange: (value) => nextServices.setRoutePreference(value),
      options: snapshot.routePreference.options.map((option) => ({ value: option.value, title: option.label, disabled: option.disabled, data: { 'data-route-preference': option.value } })),
    });
    if (snapshot.routePreference.reason) {
      reasonLine.update({ data: { 'data-route-preference-reason': true }, children: snapshot.routePreference.reason });
      if (snapshot.routePreference.fix) { fixBtn.update({ variant: 'quiet', label: snapshot.routePreference.fix.label, onPress: onFix, data: { 'data-route-preference-fix': true } }); setChildren(fixSlot, fixBtn.element); }
      else setChildren(fixSlot);
      setChildren(reasonSlot, reasonRow);
    } else setChildren(reasonSlot);
    setChildren(slot, section);
  };
  return { element: slot, update };
}

const SOURCE_COMMIT_URL = 'https://github.com/clocksmith/reploid/commit/';

/** The deployed build, last inside Advanced: loaded the first time Advanced opens, shown once it has loaded. */
function createBuildLine(scope: Scope) {
  const slot = createSlot();
  let requested = false;
  const show = (build: (() => Promise<BuildRecord | null>) | undefined): void => {
    if (requested || !build) return;
    requested = true;
    void build().then((record) => {
      if (!record || scope.disposed) return;
      const commit = createButton({ variant: 'quiet', label: record.commit.slice(0, 9), href: SOURCE_COMMIT_URL + record.commit,
        external: true, title: t.buildCommitTitle(record.commit) });
      setChildren(slot, Row({ gap: 'xs', data: { 'data-settings-build': record.commit }, children: [
        Text({ as: 'span', variant: 'caption', muted: true, children: t.build }),
        commit.element,
        Text({ as: 'span', variant: 'caption', muted: true, children: record.deployedAt.slice(0, 10) }),
      ] }));
    });
  };
  return { element: slot, show };
}

function createAdvancedSection(scope: Scope, initialProps: SettingsPanelProps) {
  let props = initialProps;
  let advanced = false;
  let networkFocus = 0;
  let networkError = '';
  let webSearchEntry: { scope: Scope; handle: ReturnType<typeof createWebSearchSettings> } | null = null;

  const remoteToggle = createToggle({ icon: 'peers', title: props.services.choices.networkAnswers.label, help: props.services.choices.networkAnswers.help, checked: false, onChange: () => undefined, data: { 'data-remote-permission-settings': true, 'data-remote-answers-toggle': true } });
  const remoteSlot = createSlot();
  const networkErrorLine = createStatusLine({ children: '' });
  const networkErrorSlot = createSlot();
  const webSearchSlot = createSlot();
  let browserSearchEntry: { scope: Scope; handle: ReturnType<typeof createBrowserSearchSettings> } | null = null;
  const browserSearchSlot = createSlot();
  const engine = props.services.engine;
  const engineDetails = engine ? preferredDisclosure(scope, props.services.technicalDetails, { quiet: true, summary: strings.common.technicalDetails, children: Facts({
    items: [['Bundled engine', `Doppler ${engine.version}`], ['Package integrity', engine.integrity]],
  }) }) : null;
  const buildLine = createBuildLine(scope);
  const docsLink = createButton({ variant: 'quiet', icon: 'docs', label: strings.workspace.docs, href: '/docs', data: { 'data-open-docs': true } });
  const advancedBody = Stack({ gap: 'md', data: { 'data-settings-advanced-body': true }, children: [remoteSlot, networkErrorSlot, webSearchSlot, browserSearchSlot, engineDetails, Row({ gap: 'sm', children: [docsLink.element] }), buildLine.element] });
  const disclosure = createDisclosure({ quiet: true, open: advanced, onToggle: (next) => { advanced = next; sync(); }, summary: t.advancedSummary, data: { 'data-settings-advanced': true }, children: advancedBody });
  const section = Section({ title: t.advanced, children: List({ children: disclosure.element }) });

  const sync = (): void => {
    const { services } = props;
    const { choices } = services;
    const snapshot = services.snapshot.getState();
    disclosure.update({ quiet: true, open: advanced, onToggle: (next) => { advanced = next; sync(); }, summary: t.advancedSummary, data: { 'data-settings-advanced': true }, children: advancedBody });
    if (snapshot.remoteAnswers) {
      remoteToggle.update({
        icon: 'peers', title: choices.networkAnswers.label, help: choices.networkAnswers.help, focusSignal: networkFocus,
        status: snapshot.remoteAnswers.status, checked: snapshot.remoteAnswers.enabled,
        onChange: (on) => { networkError = ''; sync(); void services.setRemoteAnswersEnabled(on).catch((error: unknown) => { networkError = errorMessage(error); if (!scope.disposed) sync(); }); },
        data: { 'data-remote-permission-settings': true, 'data-remote-answers-toggle': true },
      });
      setChildren(remoteSlot, remoteToggle.element);
    } else setChildren(remoteSlot);
    if (networkError) { networkErrorLine.update({ children: networkError }); setChildren(networkErrorSlot, networkErrorLine.element); }
    else setChildren(networkErrorSlot);
    if (services.webSearch) {
      if (!webSearchEntry) { const s = scope.child(); webSearchEntry = { scope: s, handle: createWebSearchSettings(s, { port: services.webSearch, choices }) }; setChildren(webSearchSlot, webSearchEntry.handle.element); }
      else webSearchEntry.handle.update({ port: services.webSearch, choices });
    } else if (webSearchEntry) { webSearchEntry.scope.dispose(); webSearchEntry = null; setChildren(webSearchSlot); }
    if (services.browserSearch) {
      if (!browserSearchEntry) { const s = scope.child(); browserSearchEntry = { scope: s, handle: createBrowserSearchSettings(s, { port: services.browserSearch }) }; setChildren(browserSearchSlot, browserSearchEntry.handle.element); }
      else browserSearchEntry.handle.update({ port: services.browserSearch });
    } else if (browserSearchEntry) { browserSearchEntry.scope.dispose(); browserSearchEntry = null; setChildren(browserSearchSlot); }
    if (advanced) buildLine.show(services.build);
  };

  return {
    element: section,
    openNetwork() { advanced = true; networkFocus += 1; sync(); },
    update(next: SettingsPanelProps) { props = next; sync(); },
  };
}

/**
 * Creates an updatable SettingsPanel handle subscribing to host stores on `scope` and keeping
 * disclosures, toggles, fields, and dialogs alive in place.
 */
export function createSettingsPanel(
  scope: Scope,
  initialProps: SettingsPanelProps,
): ControlHandle<HTMLDivElement, SettingsPanelProps> {
  let props = initialProps;
  let localDataEntry: { scope: Scope; handle: ReturnType<typeof createLocalDataSection> } | null = null;
  let answererEntry: { scope: Scope; handle: ReturnType<typeof createAnswererSection> } | null = null;

  const detailChoice = props.services.choices.technicalDetails;
  const saveError = createSlot();
  const updatePreference = (on: boolean) => {
    const saved = props.services.technicalDetails?.set(on);
    setChildren(saveError, saved ? null : Text({ variant: 'small', children: 'This browser could not save that display preference.' }));
    syncPreference();
  };
  const toggleProps = () => ({ title: detailChoice.label, help: detailChoice.help, checked: props.services.technicalDetails?.getState() ?? false, onChange: updatePreference });
  const preferences = createToggle(toggleProps());
  const syncPreference = () => preferences.update(toggleProps());
  if (props.services.technicalDetails) scope.subscribe(props.services.technicalDetails.subscribe, syncPreference);
  const appearanceSection = createAppearanceSection(scope, props.appearance, props.services.choices.appearance, [List({ children: preferences.element }), saveError]);
  const advancedSection = createAdvancedSection(scope, props);
  const routingSection = createRoutingSection(props.services, () => advancedSection.openNetwork());
  const storageSection = createStorageSection(scope, { services: props.services });
  const localDataSlot = createSlot();
  const answererSlot = createSlot();
  const creditsSection = createCreditsSection(scope, { account: props.services.creditAccount, setting: props.services.choices.spendingLimit });

  const sync = (): void => {
    const { services, appearance } = props;
    const snapshot = services.snapshot.getState();
    appearanceSection.update(appearance, services.choices.appearance);
    routingSection.update(services, snapshot);
    storageSection.update({ services });
    if (services.localData) {
      if (!localDataEntry) { const s = scope.child(); localDataEntry = { scope: s, handle: createLocalDataSection(s, { port: services.localData }) }; setChildren(localDataSlot, localDataEntry.handle.element); }
      else localDataEntry.handle.update({ port: services.localData });
    } else if (localDataEntry) { localDataEntry.scope.dispose(); localDataEntry = null; setChildren(localDataSlot); }
    creditsSection.update({ account: services.creditAccount, setting: services.choices.spendingLimit });
    if (services.answerer) {
      if (!answererEntry) { const s = scope.child(); answererEntry = { scope: s, handle: createAnswererSection(s, { port: services.answerer }) }; setChildren(answererSlot, answererEntry.handle.element); }
      else answererEntry.handle.update({ port: services.answerer });
    } else if (answererEntry) { answererEntry.scope.dispose(); answererEntry = null; setChildren(answererSlot); }
    advancedSection.update(props);
  };

  const bindSnapshot = createStoreBinding(scope, sync);
  bindSnapshot(props.services.snapshot);
  const children: DomChild[] = [appearanceSection.element, routingSection.element, storageSection.element, localDataSlot, creditsSection.element, answererSlot, advancedSection.element];
  return { element: Stack({ gap: 'xl', data: { 'data-settings': true }, children }), update(next) { props = next; bindSnapshot(next.services.snapshot); sync(); } };
}

/**
 * The Settings page: appearance, answer preference, storage and file sharing, this browser's data, credits, who answers
 * (the network or a chosen Node server), and
 * the advanced network answers, web search and engine information. Every effect is the host's; this screen reports it.
 */
export function SettingsPanel(props: SettingsPanelProps, scope: Scope): HTMLDivElement {
  return createSettingsPanel(scope, props).element;
}
