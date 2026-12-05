/** Every Poolday string of the browser-extension search route, in one block for the owner's review. */

/* PLACEHOLDER COPY: BEGIN. Not owner-approved wording; replace before release. */
export const BROWSER_SEARCH_COPY = Object.freeze({
  title: 'Search through the browser extension',
  help: 'Let the model search through the Reploid search extension in this browser when it needs sources.',
  disclosure: host => `If the model searches, the extension sends the current message to ${host} and reads the result pages from their own sites without your sign-ins.`,
  notConnected: 'The search extension is not connected in this browser.',
  notAllowed: 'Open the search extension and allow this site first.',
  serviceChanged: 'The search extension uses a search service this page does not offer.',
  searchServerSet: 'Off while a search server is set. The search server is used instead.',
  storageUnavailable: 'Browser storage is unavailable.',
  composerRecipient: host => `${host} (through the search extension in this browser)`
});
/* PLACEHOLDER COPY: END. */
