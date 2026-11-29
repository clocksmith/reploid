import { describe, expect, it } from 'vitest';
import { WEB_SETTINGS, fileModeAllowsDownload, readBrowserToggle, resolveWebSetting } from '../../apps/poolday/config/web-settings.js';
import { createRemoteAccessPreference } from '../../apps/poolday/host/chat-remote-permission.js';
import { createChatContext } from '../../apps/poolday/host/chat-context.js';
import { createRoutePreference, ROUTE_PREFERENCES } from '../../apps/poolday/host/route-preference.js';
import { projectFileSharing, projectWebSearch } from '../../apps/poolday/host/decisions/settings.js';
import { createScopedReploidStorage } from '../../shared/instance.js';
import { createEarningAccount } from '../../apps/poolday/host/credits/browser.js';

describe('web settings contract', () => {
  it('defaults to cached contribution but preserves each stored opt-out', () => {
    for (const setting of [WEB_SETTINGS.publicNetwork, WEB_SETTINGS.answerRequests, WEB_SETTINGS.shareModelFiles, WEB_SETTINGS.helpPeersConnect]) {
      expect(readBrowserToggle(null, setting)).toBe(true);
      expect(readBrowserToggle({ getItem: key => key === setting.storageKey ? 'false' : null }, setting)).toBe(false);
    }
    expect(WEB_SETTINGS.shareModelFiles.surfaces).toEqual(['computers.contribution', 'settings.storage']);
    expect(fileModeAllowsDownload(WEB_SETTINGS.filesToShare.defaultValue)).toBe(false);
    expect(WEB_SETTINGS.filesToShare.options.filter(({ value }) => fileModeAllowsDownload(value)).map(({ value }) => value))
      .toEqual(['bounded-acquisition', 'full-model']);
  });

  it('declares one owner and location per choice and keeps temporary inputs out of profile storage', () => {
    for (const [id, choice] of Object.entries(WEB_SETTINGS)) {
      expect(choice).toMatchObject({ id, owner: expect.any(String), label: expect.any(String), help: expect.any(String) });
      expect(choice.surfaces[0]).toBe(choice.location);
      expect(resolveWebSetting(id)).toEqual({ requested: choice.defaultValue, effective: choice.defaultValue, reason: null });
      if (choice.persistence !== 'browser-profile') expect(choice.storageKey).toBeUndefined();
    }
    expect(WEB_SETTINGS.downloadAllowance.persistence).toBe('memory');
    expect(WEB_SETTINGS.contextWords.persistence).toBe('thread-record');
    expect(WEB_SETTINGS.webSearch.scope).toBe('recipient');
  });

  it('defaults automatic downloads off and retains the existing browser choice', () => {
    const setting = WEB_SETTINGS.automaticDownloads;
    expect(setting).toMatchObject({ location: 'settings.storage', scope: 'browser', storageKey: 'reploid.auto-download.v1' });
    for (const [raw, enabled] of [[null, false], ['off', false], ['on', true], ['false', false], ['true', true], ['invalid', false]]) {
      expect(readBrowserToggle({ getItem: () => raw }, setting)).toBe(enabled);
    }
    expect(readBrowserToggle({ getItem() { throw Error('Storage denied'); } }, setting)).toBe(false);
  });

  it('preserves the requested value across availability changes and rejects unsupported choices', () => {
    expect(resolveWebSetting('answerPreference', 'faster', { available: false, reason: 'Network answers are off.' }))
      .toEqual({ requested: 'faster', effective: null, reason: 'Network answers are off.' });
    expect(resolveWebSetting('answerPreference', 'faster').effective).toBe('faster');
    expect(resolveWebSetting('contextWords', 80).requested).toBe(16);
    expect(resolveWebSetting('spendingLimit', -1).requested).toBeNull();
    expect(readBrowserToggle({ getItem() { throw Error('Storage denied'); } }, WEB_SETTINGS.shareModelFiles)).toBe(false);
  });

  it('applies the latest profile credit cap at the quote and reports a failed save without raising it', async () => {
    const records = new Map(), storageEvents = new EventTarget();
    const storage = { getItem: k => records.get(k) ?? null, setItem: (k, v) => records.set(k, v), removeItem: k => records.delete(k) };
    const options = { storage, storageEvents, signIn: {}, service: { topUps: [] } };
    const first = createEarningAccount(options), second = createEarningAccount(options);
    let displayed;
    const stop = second.subscribe(state => { displayed = state.spendingLimit; });
    first.setSpendingLimit('8');
    storageEvents.dispatchEvent(Object.assign(new Event('storage'), { key: WEB_SETTINGS.spendingLimit.storageKey, storageArea: storage }));
    expect(displayed).toBe(8);
    storage.setItem = () => { throw Error('Quota exceeded'); };
    expect(second.setSpendingLimit('10')).toBe(8);
    expect(second.state().message).toContain('Could not save');
    expect(await second.authorizeSpending({ quote: { pricing: { maxCharge: 9 } } })).toBe(false);
    first.setSpendingLimit('');
    expect(second.chargeCeiling().maximum).toBe(0);
    stop();
  });

  it('keeps a cleared inherited credit cap cleared after a named instance reloads', () => {
    const key = WEB_SETTINGS.spendingLimit.storageKey;
    const records = new Map([[key, '8']]);
    const raw = { getItem: k => records.get(k) ?? null, setItem: (k, v) => records.set(k, v), removeItem: k => records.delete(k) };
    const open = name => createEarningAccount({ storage: createScopedReploidStorage(raw, name), signIn: {}, service: { topUps: [] } });
    const first = open('first');
    expect(first.chargeCeiling().maximum).toBe(8);
    first.setSpendingLimit('');
    expect(open('first').chargeCeiling().maximum).toBe(0);
    expect(open('second').chargeCeiling().maximum).toBe(8);
  });

  it('feeds the live decision modules without overwriting existing permissions', () => {
    expect(createChatContext().metadata).toMatchObject({ enabled: true, maxWords: 16 });
    expect(createRoutePreference({ storage: null }).get()).toBe('balanced');
    expect(ROUTE_PREFERENCES).toBe(WEB_SETTINGS.answerPreference.options);
    const forNetwork = (value, getPermissions = () => []) => createRemoteAccessPreference({
      storage: { getItem: () => value }, currentNetwork: () => 'public', getPermissions
    });
    expect(forNetwork(null).enabled()).toBe(true);
    expect(forNetwork('{"public":false}').enabled()).toBe(false);
    expect(forNetwork('{"public":true}', () => []).enabled()).toBe(true);
    expect(forNetwork('{"public":"invalid"}').enabled()).toBe(false);
    expect(forNetwork(null, () => [{ networkId: 'public', revokedAt: 1 }]).enabled()).toBe(false);
    expect(projectWebSearch({ url: '', enabled: false }, null)).toMatchObject({ enabled: false, disabled: true });
    expect(projectFileSharing({ network: { files: { enabled: true, sharing: true } } }).modes.every(mode => mode.disabled)).toBe(true);
  });
});
