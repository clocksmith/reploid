# Poolday UI architecture

**Status:** canonical contract for the pure imperative DOM Poolday interface (`apps/poolday-ui`) and its design system (`packages/poolday-ui`, backed by `@reploid/poolday-dom`). Serves every product route with zero React/JSX/VDOM runtime.

## Layout

- `packages/poolday-dom` (`@reploid/poolday-dom`): vendored imperative DOM primitives, lifecycle scopes, signals, and `keyedList` / `setChildren` reconciliation. The files are plain JavaScript modules (`.mjs`) copied from `vanilla-web-starter/packages/dom/src`, each with its declaration file (`.d.mts`) from `vanilla-web-starter/types/dom`, at the commit pinned in `UPSTREAM.json`. Never edit them here: change the starter, then run `npm run sync:poolday-dom`.
- `packages/poolday-ui` (`@reploid/poolday-ui`): the design system. Components emit the primitive
  classes of `apps/poolday/styles/poolday/primitives/*.css`; tokens stay in `tokens.css`. No
  value is restated in TypeScript.
- `apps/poolday-ui/src`: features in layers (`domain`, `application` when needed,
  `infrastructure`, `presentation`), `l10n` for every visible string, and `app/` plus
  `main-*.ts` for composition. Builds land in the served tree as `apps/poolday/ui/react/*.js`
  (`scripts/build-product-entry.js`), checked by `npm run verify:browser-bundle:local`.
- `packages/reploid/src`: the API bridge. Framework-free, typed by its `.d.ts` entries.

## Layers and rules

New views keep existing DOM current with `scope.bind(store, select, apply)`, one binding per slice shown, instead of a shared sync function that has to list every view; `createEmitter` carries typed change events. Existing `scope.subscribe(store.subscribe, sync)` call sites stay valid.

This section is the canonical contract; `scripts/poolday-ui-architecture.json` is the checked
policy. Paths in `features/`, `app/` and `l10n/` are under `apps/poolday-ui/src/`.

| Layer | Path | May import |
| --- | --- | --- |
| dom | `packages/poolday-dom/src/` | DOM platform globals only (`@vanilla-web-starter/dom` subset) |
| ui | `packages/poolday-ui/src/` | `@reploid/poolday-dom`, ui; may render markup, use platform globals and set `--pool-param-*` styles |
| domain | `features/<f>/domain/` | domain |
| application | `features/<f>/application/` (when a feature needs one) | domain, application |
| infrastructure | `features/<f>/infrastructure/` | domain, infrastructure, platform globals, the API bridge's public entries, `apps/poolday/host/` and `apps/poolday/pool/` |
| presentation | `features/<f>/presentation/` | `@reploid/poolday-dom` (slots, scopes, signals, `scope.bind`, emitters, `keyedList`, `fragment`), ui, domain, application, presentation, l10n |
| composition | `app/`, `main-*.ts` | every layer, platform globals |
| l10n | `l10n/` | l10n |

Features never import each other; the composition layer joins them.

- **One library.** `packages/poolday-ui` (import `@reploid/poolday-ui`, nothing deeper) is the
  design system. Its components render the primitive classes over `tokens.css`; those
  stylesheets are the implementation and the single source of every value. No second component
  set, no page CSS.
- **Outside `packages/poolday-ui` and `packages/poolday-dom`:** no HTML elements (`el()`, `svg()`,
  `document.createElement`, raw button/input/select/textarea/a), no `className`, `style`, `.innerHTML`,
  or `dangerouslySetInnerHTML`, no literal colours, sizes or durations, and no token names (only
  the design page, which documents the tokens, names them). **Inside it:** values come from
  tokens, and `style` may set only `--pool-param-*`. Tokens are read only by primitives; screens
  are composed of primitives.
- **Choice controls by decision** ([style guide](style-guide.md#choosing-the-right-control)):
  exactly one is `SingleChoice`, several is `MultiChoice`, on/off is `Toggle`.
- **The API bridge stays pure.** `packages/reploid/src` has no framework, JSX, DOM rendering or
  presentation state, and every public entry has `.d.ts` types. Only infrastructure adapts it.

### Adding a primitive

1. Add the component (`ControlHandle` + functional wrapper) to `packages/poolday-ui/src` and export it from `index.ts`.
2. Put any new look in a primitives stylesheet using tokens (`npm run verify:pool:css`).
3. Add it to `PRIMITIVE_ORDER` in `scripts/build-poolday-design-index.mjs`, a specimen in
   `apps/poolday-ui/src/features/design/presentation/primitiveSpecimens.ts`, and an
   interaction and accessibility test in `tests/unit/poolday-ui/components.test.ts`.
4. Run `npm run build:browser-bundle`. The primitive then appears on `/design` with its tokens
   and compositions.

The checks a contributor runs are listed in [AGENTS.md](../AGENTS.md#poolday-design-system).

## Pages and navigation

**Direction since 2026-12-22: Mesh first.** Every address that names no page opens Mesh: your computers,
then the public network. Chat is one application beside it. `/work` still opens Chat, and so does a guest link,
whose Join button is there. The owner approved its release that day ([intent](../apps/poolday-ui/INTENT.md#which-page-comes-first)); it replaces
chat as the landing page and leaves the rules inside Chat as they were.

- Four destinations, the same on every page: Mesh, Jobs, Chat, Settings. Phones have them along the bottom
  edge (`TabBar`), wider screens in the header (`WorkspaceBar`). No menu holds a destination.
- `TabBar` leaves while an on-screen keyboard is open (`data-keyboard` on the frame), so the composer keeps the room.
- A page is built on its first visit and then kept (`WorkspacePage`): drafts, scroll and open sections survive.
  While hidden it is inert, its dialogs are put away unanswered and return with it, and its subscriptions wait
  (`apps/poolday-ui/src/app/pageScope.ts`). Never answer or cancel anything because its page was left.
- Jobs lists only what this browser can report: questions asked here and requests it answered for others. Work
  started from a command line is recorded on the computer that ran it. The page says whose work it lists in every
  state, and tells no jobs apart from records it could not read; nothing is invented.
- Read on a timer only while the page that shows the result is open.

## Conversation UX contract

**Owner rule (2026-12-13): chat first, diagnostics on demand.** This governs Chat, not which page opens
first. The chat shows the conversation, where a message goes, who can read it, and the next action. Nothing else.

- A failed or stopped reply is one short line, Retry, and a closed Details. Model, computer,
  timing and error text live in Details.
- The composer names the computer once, beside who can read the message.
- A conversation stays on the computer that first answered it. Retry never sends elsewhere;
  moving it is a separate, explicit choice.
- Stop keeps exactly the text already shown and claims nothing more.
- The model picker lists ready models first. A pick is never silently replaced.
- Fix wording in shared components, not per route or per screen size. Add no per-phrase
  tests; check the 320 and 390 px journey in `tests/e2e/cuj-02-ask-and-models.spec.js`.

## What the checks enforce

`scripts/check-poolday-ui-boundaries.mjs` parses every file and rejects:

- HTML elements, `el()`, DOM element creation or HTML insertion, `className`, `style`, class/style attribute writes, or `dangerouslySetInnerHTML` outside `packages/poolday-ui` / `packages/poolday-dom` (with infrastructure platform globals separated);
- literal colours (`#hex`, `rgb()`, `color-mix()` and the rest), sizes and durations in any layer;
- style parameters in the ui package that lack the `--pool-param-*` prefix, including direct calls to `style.setProperty()` and `style.removeProperty()`;
- any `react`, `react-dom`, `preact`, JSX, or `.tsx` residue in UI, build, or test layers;
- a layer importing a layer it may not, one feature importing another, a package not
  allowlisted for the layer, reaching past `@reploid/poolday-ui`'s entry, unresolvable or
  computed imports, cycles, symlinks and manifest drift;
- platform globals outside infrastructure and composition;
- for `packages/reploid/src`: UI or design-system imports, JSX, markup writes
  (`innerHTML` and the like), DOM globals, and public entries without types; only
  infrastructure may import the bridge, and only its public entries.

`scripts/verify-poolday-ui-ratchet.mjs` fails on hand-written controls, class attributes,
and composition styles in the former vanilla UI directories and their subfolders.
`tests/unit/poolday-ui-checks.test.js` exercises the guard with fixtures.

Keyboard, focus and narrow screens are checked in a browser by `npm run test:e2e:ui`
(`tests/e2e/cuj-02-ask-and-models.spec.js`, headless Chromium with the GPU disabled): no sideways
scroll or clipped control at 320 and 390 px, a visible focus ring on every control, drawers and
dialogs that take focus, close on Escape and return it. Where an open drawer covers the main column
(a phone), `Workspace` makes the main column inert, the header and the bottom bar stay in reach, and the
drawer closes on Escape from either.

These are syntactic checks, not a sandbox. Review owns meaning; behaviour tests own correctness.
Do not add exemptions: move a boundary by changing the policy and this document together.

## The design page

`/design` (`apps/poolday/design.html`, `apps/poolday-ui/src/main-design.ts`; locally
`npm start`, then `http://localhost:8000/design`) is built only from the library.
`scripts/build-poolday-design-index.mjs` reads tokens, the components and the screens and
records who uses what; the page reads token values from the served `tokens.css`. It shows
tokens (raw scales, then semantic values per theme, with use counts and unused tokens marked),
then primitives from simplest to most complex and the dependency lists for product screens. Each token lists the primitives that read it, and each primitive lists its tokens and
the compositions that use it. The Zero / X RD specimen is at `/x/design`.

## Current state

Pure imperative DOM (`apps/poolday-ui` + `packages/poolday-ui` + `packages/poolday-dom`) serves every product route. `index.html` and `pool-entry.html` load one bundle,
`/ui/react/app.js` (built from `apps/poolday-ui/src/main-app.ts`), on every product route:
the conversation workspace on `/`, `/network` and `/work`, and the pages `/ask`, `/compute`,
`/records` (also `/history`), `/improve`, `/examples`, `/experiments`, `/models` and `/operator`
(`features/shell/domain/routes.ts`). `/design` loads `/ui/react/design.js`. The legacy vanilla
shell and the React/TSX layer have both been retired; no React bundle is built
or served.

`main-app.ts` exports `initPoolHome(root, { signal })`, the entry contract the HTML pages
call, and `mountPoolday(root, { host, viewState })`, which the browser journeys use to mount the
product on a fixture host.

The screens render records and send commands. Routing, consent and receipt decisions stay
framework-free in `apps/poolday/host/decisions/` and the host; `apps/poolday/ui/pool-home/` keeps
only framework-free projections and wording those decisions read. The conversation controller
(`conversation-controller.js`) owns drafts, "Answer on", "Who can read it?", the queued Send,
the reviewed download, threads and the transcript. The transcript keeps each message's record
until that message or its attempt changes, so an update costs the same with 2 threads or 30
(`tests/unit/poolday-conversation-controller.test.js`).
