/** Every string the extension's own pages show, in one block for the owner's review. The name and description in
 * manifest.json are placeholders too. */

/* PLACEHOLDER COPY: BEGIN. Not owner-approved wording; replace before release. */
export const COPY = Object.freeze({
  heading: 'Reploid Web Search',
  disclosure: service => `If you allow a site below, Reploid on that site can ask this extension to send a search query to ${service} and to read the public result pages. Pages are read without your cookies or sign-ins. Nothing is sent until you allow the site here and turn the search on in Reploid's Settings.`,
  none: 'No Reploid site has asked to connect yet. Open Reploid in this browser first.',
  waiting: 'Asked to connect',
  allowed: 'Allowed',
  allow: 'Allow',
  remove: 'Remove'
});
/* PLACEHOLDER COPY: END. */
