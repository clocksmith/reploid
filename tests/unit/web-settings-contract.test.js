import { describe, expect, it } from 'vitest';
import { WEB_SETTINGS, fileModeAllowsDownload, readBrowserToggle } from '../../apps/poolday/config/web-settings.js';
import { createRemoteAccessPreference } from '../../apps/poolday/host/chat-remote-permission.js';
import { createChatContext } from '../../apps/poolday/host/chat-context.js';
import { createRoutePreference, ROUTE_PREFERENCES } from '../../apps/poolday/host/route-preference.js';
import { projectFileSharing, projectWebSearch } from '../../apps/poolday/host/decisions/settings.js';

describe('web settings contract', () => {
  it('defaults to cached contribution but preserves each stored opt-out', () => {
    for (const setting of [WEB_SETTINGS.publicNetwork, WEB_SETTINGS.answerRequests, WEB_SETTINGS.shareModelFiles, WEB_SETTINGS.helpPeersConnect]) {
      expect(readBrowserToggle(null, setting)).toBe(true);
      expect(readBrowserToggle({ getItem: key => key === setting.storageKey ? 'false' : null }, setting)).toBe(false);
    }
    expect(WEB_SETTINGS.shareModelFiles.surfaces).toEqual(['settings.storage', 'computers.contribution']);
    expect(fileModeAllowsDownload(WEB_SETTINGS.filesToShare.defaultValue)).toBe(false);
    expect(WEB_SETTINGS.filesToShare.options.filter(({ value }) => fileModeAllowsDownload(value)).map(({ value }) => value))
      .toEqual(['bounded-acquisition', 'full-model']);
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
