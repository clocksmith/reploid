import { describe, expect, it } from 'vitest';
import { webSearchDisclosure, webSearchRecipient } from '../../apps/poolday/ui/pool-home/web-search-settings.js';

describe('Poolday web search recipient labels', () => {
  // Who a sentence says receives what is sent. The surrounding prose is owner copy; the recipient is the contract.
  const recipientOf = disclosure => /([^.,]+?) receives the current message/.exec(disclosure)?.[1].trim() ?? null;
  const builtIn = (provider, available = true) => ({ available: () => available, state: () => ({ provider }) });

  it('names the actual contributor engine in settings and the composer', () => {
    const google = 'contributor-google-browser', bing = 'contributor-bing';
    expect(webSearchDisclosure({}, builtIn(google))).toContain('Google in a dedicated browser');
    expect(webSearchDisclosure({}, builtIn(bing))).toContain('Bing');
    for (const provider of [google, bing]) expect(recipientOf(webSearchDisclosure({}, builtIn(provider)))).toBe('the contributor');
    expect(webSearchDisclosure({}, builtIn(google))).not.toMatch(/Bing|Brave/);
    expect(webSearchDisclosure({}, builtIn(bing))).not.toMatch(/Google|Brave/);
    expect(webSearchRecipient({ route: 'contributor-search', provider: google })).toBe('the search contributor and Google');
    expect(webSearchRecipient({ route: 'contributor-search', provider: bing })).toBe('the search contributor and Bing');
  });

  it('names Brave only on a selected Brave route', () => {
    expect(recipientOf(webSearchDisclosure({}, builtIn('brave')))).toBe('Brave');
    expect(webSearchDisclosure({}, builtIn('brave'))).not.toMatch(/Google|Bing|contributor/i);
    expect(webSearchRecipient({ route: 'search', provider: 'brave' })).toBe('Brave Search');
    expect(webSearchRecipient({ route: 'contributor-search', provider: 'brave' })).toBeNull();
    expect(webSearchRecipient({ route: 'search', provider: 'searxng' })).toBeNull();
    expect(webSearchDisclosure({}, builtIn('brave', false))).toBe('Built-in search is unavailable.');
    // An unidentified service is never presented as a named recipient.
    expect(recipientOf(webSearchDisclosure({}, builtIn('searxng')))).toBeNull();
    expect(webSearchDisclosure({}, builtIn('searxng'))).not.toMatch(/Brave|Google|Bing|contributor/i);
  });

  it('labels personal MCP with the configured recipient, independently of the built-in offer', () => {
    const url = 'https://mcp.example.test/search', recipient = 'mcp.example.test';
    const disclosure = webSearchDisclosure({ url, recipient, enabled: true }, builtIn('contributor-google-browser'));
    expect(disclosure).toContain(`${recipient} receives the current message`);
    expect(disclosure).not.toMatch(/Brave|Google|Bing|contributor/i);
    expect(webSearchRecipient({ route: 'contributor-search', provider: 'contributor-google-browser', personalRecipient: recipient })).toBe(recipient);
    expect(webSearchRecipient({ route: 'device-search', provider: 'contributor-bing' })).toBe('your configured search server');
  });
});
