# CATSCAN: Browser Tab Host

Parent: [Shared Browser Code](../CATSCAN.md)

## Target
Run Reploid as a browser tab for any app: join, ask, answer for others, share model files.

## Authority
- Owns the tab's client API and executor, network connections, stored network choices, model files and caches, contribution, credited connection, split residents and adapter checks.
- Does not own conversations, screens, setting names shown to people, search, or which model a person is offered; the app does.

## Scope
This directory and the files [`browser-tab.js`](browser-tab.js) reaches in `shared/providers`, `shared/infrastructure` and `shared/pool`. Files a Node server imports here (`work-partition-*.js`, `partition-release.js`, `model-providers.js`, `earning/client.js`) run in both forms and load no browser storage.

## Contracts
Inputs: storage; an app's optional ports (`rankProviders`, `participantIdentity`, `getBlockedComputers`, `openPeerOffers`, `webWorker`).
Outputs: `openBrowserTab()` gives `inference` ([client API](../../packages/reploid/src/inference/CATSCAN.md)) and `network`, the connection itself.

## Invariants
- `inference` states one route before anything is sent: this computer, one peer, or an approved split. An explicit route is kept; no model is downloaded to answer.
- An app runs requests through [the client API](tab-inference.js), never [the executor](chat-execution.js); `npm run verify:layers` checks it.
- The entry loads no app: every file it reaches is shared, and shared files load only shared files.
- [Saved choices](network-choices.js) keep their names; one that cannot be read is off.
- Discovery and cached contribution default on; earning defaults off. Only cached models and files are shared.
- Contributors retain profile signing slots via Web Locks; copied tabs get distinct slots and fresh session IDs without migrating keys or claiming hardware uniqueness.
- Only an adapter whose published evaluation recomputes to a pass is offered.
- A stored model is read only after its files match their hashes. For an answer on this computer, files unchanged since their last [complete check](checked-files.js) are read first and hashed again once the model stops reading; damage ends the session. Work for others never skips the first check.
- Served paths, databases, locks and worker URLs stay as saved browsers know them.

## Acceptance
Evidence: [client API](../../tests/integration/client-api-contract.test.js), [routes](../../tests/unit/tab-inference.test.js), [races](../../tests/unit/work-swarm-lifecycle.test.js), [choices](../../tests/unit/network-choices.test.js), `npm run verify:ownership-inventory`.

## Non-goals
- A page that only asks; [`@reploid/core/inference/network`](../../packages/reploid/src/inference/network.js) is smaller.

## Freedom
Any mechanism that preserves these boundaries.
