/** Search/extraction through one disclosed contributor, pinned for the complete retrieval.
 * `service` is one service id or several in order of preference: the first one a contributor offers is used, and
 * the provider's name, identity and disclosure all follow that one service. */
import { WEB_ACCESS_POLICY as policy } from '../../../packages/reploid/src/mesh/index.js';
import { contributorSearchPath } from '../../../packages/reploid/src/retrieval/index.js';

export function createContributorSearch({ network, service = 'google-browser' }) {
  const services = [service].flat();
  const selected = () => {
    const offers = network()?.getOffers() || [];
    for (const wanted of services) {
      const offer = offers.find(item => item.service === wanted && item.version === policy.services[wanted]);
      if (offer) return offer;
    }
    return null;
  };
  service = services[0];
  const identity = offer => `reploid.contributor-search/${offer?.participantId || 'unavailable'}/${offer?.service || 'unavailable'}/${offer?.version || 'unavailable'}`;
  const provider = Object.freeze({
    get id() { return identity(selected()); }, get version() { return selected()?.version || '1'; }, get searchProvider() { return `contributor-${selected()?.service || service}`; }, supply: 'contributor', costBearer: 'operator',
    get searchPeer() { return selected()?.participantId ?? null; },
    // The recipients of a query: the selected contributor, then the search service its service id is installed for.
    describeDisclosure(detail) {
      const offer = selected();
      if (!offer || detail.id !== identity(offer)) throw new Error('Search contributor changed; allow search again');
      return contributorSearchPath(detail, { contributor: offer.participantId, service: offer.service });
    },
    async search(query, limits, signal, { providerId } = {}) {
      const offer = selected(), owner = network();
      if (!offer || providerId !== identity(offer)) throw new Error('Search contributor changed; allow search again');
      const result = await owner.request(offer, 'search', { query, maxResults: Math.min(limits.maxResults, policy.maxResults) }, signal);
      return { ...result, results: result.results.map(source => ({ ...source, webContributor: offer })) };
    }
  });
  const extractor = Object.freeze({ id: 'reploid.contributor-page-extract', version: '1',
    // The recipients of a page read: the same contributor, then the page's own site.
    describeDisclosure(detail) {
      const offer = selected();
      if (!offer) throw new Error('Search contributor disconnected');
      return contributorSearchPath(detail, { contributor: offer.participantId, service: offer.service });
    },
    extract({ source, query, limits, signal, providerId }) {
      if (identity(source.webContributor) !== providerId) throw new Error('Search source belongs to another contributor');
      const owner = network();
      if (!owner) throw new Error('Search contributor disconnected');
      return owner.request(source.webContributor, 'extract', { source: { sourceId: source.sourceId, url: source.url, fetchToken: source.fetchToken },
        query, maxCharacters: Math.min(limits.maxSourceCharacters, policy.maxSourceCharacters) }, signal);
    }
  });
  // Qualified once a contributor offers the exact service: its advert selects nothing, and the recipients above
  // come from the installed service table and the verified participant identity.
  return Object.freeze({ provider, extractor, available: () => Boolean(selected()), qualified: () => Boolean(selected()),
    // How long a contributor's first offer can still take, in ms (web-access-network.js).
    arrivesWithin: () => network()?.arrivesWithin() ?? 0 });
}
