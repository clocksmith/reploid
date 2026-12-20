// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { NETWORK_CHOICES, readNetworkChoice } from '../../shared/host/network-choices.js';
import { WEB_SETTINGS, readBrowserToggle } from '../../apps/poolday/config/web-settings.js';

const saved = value => ({ getItem: () => value });

describe('the network choices of a browser tab', () => {
  it('keeps the names and defaults people already have saved', () => {
    expect(NETWORK_CHOICES).toEqual({
      publicNetwork: { storageKey: 'REPLOID_NETWORK_ENABLED_V2', defaultValue: true },
      answerRequests: { storageKey: 'REPLOID_PRODUCER_COMPUTE_CHOICE', defaultValue: true },
      shareModelFiles: { storageKey: 'REPLOID_PRODUCER_FILES_CHOICE', defaultValue: true },
      earnServiceCredits: { storageKey: 'REPLOID_FLEET_BROWSER_EARNING_V1', defaultValue: false },
      helpPeersConnect: { storageKey: 'REPLOID_INTRODUCTIONS_ENABLED', defaultValue: true }
    });
  });
  it.each(Object.keys(NETWORK_CHOICES))('Poolday shows and reads the same %s', id => {
    expect(WEB_SETTINGS[id]).toMatchObject({ ...NETWORK_CHOICES[id], type: 'boolean' });
    for (const value of [null, 'true', 'false', 'on', '']) {
      const expected = value === null ? NETWORK_CHOICES[id].defaultValue : value === 'true';
      expect(readNetworkChoice(saved(value), NETWORK_CHOICES[id])).toBe(expected);
      expect(readBrowserToggle(saved(value), WEB_SETTINGS[id])).toBe(expected);
    }
  });
  it('is off when the saved choice cannot be read', () => {
    const storage = { getItem() { throw new Error('denied'); } };
    for (const choice of Object.values(NETWORK_CHOICES)) expect(readNetworkChoice(storage, choice)).toBe(false);
  });
});
