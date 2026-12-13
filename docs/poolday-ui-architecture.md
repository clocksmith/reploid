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

## Conversation UX contract

**Owner rule: conversation first; diagnostics on demand (2026-12-13).** On a
phone, chat should read like a conversation. A failed or stopped turn shows
one plain status and the next available action. Preserve partial text and
say when it is unverified. No “System” voice, duplicate explanation, raw
diagnostic, or standalone copy button for an empty reply. Put timing, model,
route, retry history, and copying error details in a closed Details control.
Do not repeat the same recovery advice at the composer and in the transcript.

The composer shows one destination and one clear statement of who can read.
If the adjacent control already names the same reader, don't print the name
again. Never compress away consent, a distinct reader, a change of recipient,
an actual cost or hold, or the fact that partial output is unverified.
Retry must not silently send to another computer.

Apply this in shared transcript and composer components, not route-by-route
copy or phone-specific string overrides. Write the person's situation in one
short sentence; let the button name the action. Extend the existing state
check and inspect the 320/390 px journey with Details closed and open.
Don't add a separate lint framework or a test for each phrase. On mobile,
small message actions stay beside their message, not in rows of their own.
Show one optional starter only on an empty, writable chat. A tab handover has
one action and no sample prompts; never present a handover as a fresh chat.

The [Poolday workspace intent](../apps/poolday-ui/INTENT.md) sets the product outcome:
type and send on the first visit, without learning how the mesh works. This section is
the interaction contract for the composer, model picker, transcript and Activity; the
[critical journeys](critical-user-journeys.md#requester) own release acceptance. Apply
these rules before considering a new component, token, preference or layout.

| Rule | Required behavior | What a regression check must show |
| --- | --- | --- |
| One source of truth | The conversation controller projects current eligibility for the selected model and route, and separately projects the recorded attempt state. The composer, picker, transcript and Activity render those facts; a view must not infer readiness from discovery, a connected peer, or the existence of a model. A historical attempt does not change when current capacity does. | The same model and route cannot be ready and busy in the same snapshot. A previous busy attempt stays busy in history after capacity returns; the present composer can then be ready. |
| Explain the actual state | Distinguish finding a computer, waiting in an admitted queue, no eligible computer, all eligible computers busy, preparing, streaming, completed, interrupted and stopped. A refusal before generation is not an interrupted answer. A live queued request is not a failure. Keep peer/protocol and timing details in Activity, not in the primary recovery text. | With a supported model but no free slot, there is no interrupted-answer copy. Losing an executing peer does not look like successful completion, and undisclosed or unknown remote cleanup is never presented as confirmed. |
| Make the next action obvious | Give the current task one visually primary action using shared controls: Send for a draft, Stop for an active attempt, or one eligible recovery action after failure. Do not place stale instructions next to an unavailable control. Use a verb describing the next click: choosing another model is not retrying the failed prompt. Preserve the draft and prior attempt. | Busy, unavailable and connection-loss fixtures each show one actionable primary recovery or a truthful reason no action is enabled. Opening a model chooser sends nothing; a retry is an explicit new attempt. |
| Show ready choices first | In the model picker, order by eligibility for the selected route: ready choices first, then not-ready choices with their reason. Keep model size and catalog details subordinate to availability. A previously chosen but unavailable model stays identifiable and is never silently replaced. | A ready large model is reachable before unavailable small models. An explicit unavailable pick remains selected across discovery changes and does not dispatch to a different model. |
| Disclose before sending | Keep the selected model, execution destination and who can read the prompt available before dispatch. Apply the [public-page disclosure rule](critical-user-journeys.md#rules-that-follow-from-them): consequence-bearing text must be visible and untruncated at phone widths, not conveyed solely by an icon, tooltip or colour. Route, model, or recipient changes are never a hidden retry; changed recipients require fresh permission. | Opening an alternative, cancelling it or merely selecting a model does not resend. A retry that changes readers requires visible disclosure and a deliberate confirmation before any dispatch. |
| One computer per conversation | A conversation is pinned to the computer its first answer (or sent attempt) reached, by the evidence that names one computer: this computer, or one verified remote recipient of a whole-request route; split and pooled routes pin nothing. The pin is saved with the conversation. Every send (new message, held send, Retry) allows only that computer, and the composer names it ("<name> can read this"). While it cannot answer, nothing is sent and the draft stays: "<name> is offline." with Retry, which waits for it, and a separate "Ask another computer", the only way to move the conversation, approved for the new computer first. Choosing another computer or model in the composer starts over. | After a reload, a follow-up goes to the same computer or is held for it; another computer serving the model never answers unasked, and a refused or declined send leaves the pin where it was. |
| Stop is truthful | A stopped attempt with no retained output says it stopped before a reply was shown. Tell users a partial answer is saved only if it exists and is retained. Distinguish local stop from pending or unknown remote cleanup; late output must not change the stopped result. | Stop a queued attempt and a streaming attempt. The former shows no saved-answer claim, the latter keeps exactly the published prefix, and neither displays late output or disturbs another chat. |

### Review gate for UX changes

- Change behavior at its owner: state projection in the host/controller, wording in the
  owning localization layer, and presentation using the existing component catalog. Remove
  redundant copy and controls before adding a new surface. Use the shared hierarchy and
  tokens; do not fix a journey with page CSS, a one-off fork of a primitive, or a new icon
  that contradicts its text. Use the existing [primitive procedure](#adding-a-primitive)
  only if no shared primitive expresses the interaction.
- For a behavior change, add or strengthen a deterministic assertion at the state owner and
  a browser journey assertion when the visible interaction changes. In
  [the requester browser journey](../tests/e2e/cuj-02-ask-and-models.spec.js), cover the
  changed first-use or recovery path at 320/390 px and desktop. Check accessible names,
  keyboard operation, focus return, and no clipping or horizontal overflow where the
  changed controls appear. Keep the acceptance checks in
  [REQ-03](critical-user-journeys.md#req-03--start-with-another-supported-model),
  [REQ-06](critical-user-journeys.md#req-06--stop-one-response),
  [REQ-07](critical-user-journeys.md#req-07--reconnect-or-retry-an-interrupted-answer) and
  [CHECK-01](critical-user-journeys.md#check-01--control-disclosure-to-contributors) in view.
- Record the compared build or revision, viewport, fixture versus live execution, screenshots
  of the changed states, and what was not exercised. Emulated phone width is not a
  physical-phone pass; a recorded journey or screenshot is not an automated assertion.
- An exception or changed rule needs an explicit owner decision recorded in this contract
  and the corresponding journey or checked policy in the same change: scope, reason,
  replacement acceptance evidence, and the condition for removing a temporary exception.
  No unrecorded route-specific exceptions, weakening a test to fit a patch, or treating
  an unchecked state as a pass.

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
and composition styles in the former vanilla UI directories.
`tests/unit/poolday-ui-checks.test.js` exercises the guard with fixtures.

Keyboard, focus and narrow screens are checked in a browser by `npm run test:e2e:ui`
(`tests/e2e/cuj-02-ask-and-models.spec.js`, headless Chromium with the GPU disabled): no sideways
scroll or clipped control at 320 and 390 px, a visible focus ring on every control, drawers and
dialogs that take focus, close on Escape and return it. Where an open drawer covers the main column
(a phone), `Workspace` makes the main column inert and the drawer closes on Escape from the bar.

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
