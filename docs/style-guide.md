# REPLOID Style Guide

## Execution and lifecycle code

Follow the nearest CATSCAN for ownership. Reusable orchestration belongs in
`packages/reploid/src`; host adapters supply runtime, storage and authorization
ports. UI renders authoritative state. Keep model mathematics in the execution
backend, and regenerate browser mirrors from their canonical source.

- Give identity comparison, admission and execution separate named functions.
  Share a check when local and remote paths enforce the same contract; keep
  distinct protocol and settlement rules explicit.
- Snapshot caller configuration and selected provider bindings before asynchronous
  work. Pass copies to callbacks and provider ports; never let them mutate the
  evidence later used to accept an outcome.
- Recheck readiness and the selected identity after asynchronous authorization,
  before dispatch, and before publishing execution output. An authorization result
  does not freeze the underlying provider. Rejection must not silently select a
  replacement provider or expand a disclosure grant.
- Keep requested selection separate from the selected execution identity. Automatic
  selection still binds the chosen model/artifact. Legacy missing identity remains
  missing evidence; never present it as qualification for a new backend.
- Withdraw admission before stopping; retain ownership until preparation, active
  work and cleanup settle. Failed cleanup must stay retryable and visible.
- Use explicit lifecycle names, early guards and small helpers rather than nested
  ternaries or multi-action lines at ownership boundaries. Explain why a guard or
  ordering constraint exists, rather than narrating each statement.
- Test the actual failure boundary: delayed authorization, changed artifacts,
  callback mutation, cancellation, and a valid matching request. Keep physical
  inference and deployment claims separate from test-provider results.

The whole-model binding checks in
[peer-generation.js](../packages/reploid/src/mesh/peer-generation.js) and their
[regression tests](../tests/unit/peer-generation-threads.test.js) exercise these
rules. This guide adds no backend support or public service promise.

## Engineering checklist and enforcement

| Standard | Evidence |
| --- | --- |
| Locate the existing owner before adding a validator, serializer, lifecycle helper or UI primitive. Share only equivalent contracts; preserve permissions, signed bytes, failure handling and resource ownership. Name a responsibility, not a generic utility bucket. | Layer checks plus focused consumer and failure tests; equivalence requires review. |
| Keep browser, Node and worker dependencies distinct. Authored code and new modules must have no unused variables, and new modules must have no nested ternaries. | `npm run lint` applies the new-module rules against `origin/main` (`scripts/lint-changed-code.js`; CI passes `--base <commit>` for the pushed range). `scripts/eslint.config.js` scopes globals and enforces `no-unused-vars` across authored code and the checked test fixtures. |
| Give extracted modules explicit inputs and ownership. Prefer existing components and tokens to copied markup/styles. | Nearest CATSCAN, consumer tests, CSS layer checker and relevant browser checks. |
| New or changed exceptions identify paths, reason and removal condition. Generated SDK/source mirrors are generated artifacts, not independent implementations. | `node scripts/verify-layers.js --source-only` validates source boundaries, parsing, cycles and exception owner files/removal conditions in CI. Delivery checks remain with the existing mirror and bundle steps. |
| Verify affected behavior, then stop. A passing scoped check does not establish whole-tree compliance, GPU qualification or production deployment. | `AGENTS.md` development verification; no new full-suite or campaign gate. |

Source checking and browser-tree rewriting share
[`browserModuleReferences`](../server/browser-module-references.js). It recognizes
imports and `new URL(path, import.meta.url)` assets; ordinary data strings stay
unchanged and syntax failures are errors. Source checks do not rebuild bundles.

Resident execution lives in `packages/reploid/src/adapters/resident-execution.js`.
Hosts supply provider construction, storage lifetime, catalog configuration and
observers. Browser storage leases and native filesystem policy stay with their
hosts. The UI calls `setComputeContribution(enabled)` and renders host network
state; explicit model setup is a separate action. Compatibility re-exports preserve
existing imports without maintaining another implementation.

## Test value

Every test must identify an observable behavior and the defect it would catch.
An assertion is useful only when its failure calls for a concrete repair to that
behavior or its test fixture.

- Do not add tests that copy configuration literals, pin current model lists,
  benchmark winners, timestamps or tuning values, search source text for an
  implementation spelling, or compare hand-maintained mirror files.
- Test configuration through its consumer: precedence, explicit nulls, rejected
  inputs, authorization, serialization and resulting execution. Configuration
  is data, not a second implementation to reproduce in assertions.
- Expected results need an independent contract or oracle. Do not calculate
  expectations with the same helper under test or duplicate its branches.
- Use controlled fixtures, temporary files and deterministic clocks. Ordinary
  tests must not require old local benchmark output, current production state,
  network access or a fresh qualification campaign.
- Keep one canonical generator/schema check where delivery requires it; run it
  when its inputs change. Do not duplicate that check in unit tests. Test the
  generator or validator itself with valid, invalid and failure-path inputs.
- When a test repeatedly fails, identify its protected behavior. Fix a real
  defect; replace a brittle fixture or assertion; delete a test with no remaining
  behavioral obligation. Do not preserve permanent noise, blindly update
  snapshots, weaken safety assertions, or delete a useful test just to get green.

## Browser Library Conventions

- `packages/reploid/` is the publishable browser library. The root package is private application tooling.
- Use ESM `.js` implementations and separate `.d.ts` declarations for package modules.
- JSON owns schemas, defaults, profiles and selectable policy. JavaScript implements algorithms and orchestration; Doppler owns model execution.
- Resolve configuration once: schema defaults, explicit chain, selected profile, application overrides, allowlisted request overrides. Retain provenance and a canonical identity.
- Constructors consume validated immutable configuration. Do not read route URLs, application globals, localStorage or credentials to manufacture runtime defaults.
- Null disables a nullable field deliberately; undefined in a supplied configuration is an error.
- Register functions, credentials, stores, model sessions and network handles as host ports. JSON names their identifiers and cannot broaden host authorization.
- Importing a public entry must not connect peers, fetch models, access storage or register service workers.
- Keep package exports explicit and publish only allowlisted source, declarations and required assets. Never import outside the package into `self/`, server code or Node services.
- Keep assignment and swarm protocol adapters distinct until equivalence is demonstrated. Joining a room does not authorize artifact supply, job execution or candidate sharing.
- Every owned resource has a close path. Borrowed resources remain caller-owned. Cancellation ports must document cooperative cancellation limits.
- Dynamic module loading requires an explicit asset/loader contract. A worker is not, by itself, an isolation boundary.
- Generated browser delivery copies have one canonical package source. Edit the package and regenerate, never hand-maintain an application fork.

### Application VFS Loading

Use `loadVfsModule` for VFS blob imports: its import rewriter resolves relative paths against the original VFS module path. Register required host assets in `self/manifest.js`. Raw blob imports without that rewriter must be single-file or use absolute URLs.

---

## Monochrome/Terminal Symbol Mapping

[`docs/EMOJI.md`](EMOJI.md) is the single source of truth for approved Unicode symbols and checkboxes. Never use emojis in source code, documentation, or blueprints.

## Writing Style

### Prose Guidelines

- **Terse, direct sentences** - Avoid filler words
- **No emdashes** - Use hyphens, colons, or separate sentences
- **Active voice** - "Agent executes tool" not "Tool is executed by agent"
- **Present tense** - "Returns result" not "Will return result"

### Documentation Format

- Use tables for structured data (options, configurations, comparisons)
- Use code blocks for examples, commands, file paths
- Use bullet points for lists of 3+ items
- Use `---` horizontal rules to separate major sections
- End docs with `*Last updated: Month Year*`

---

## Poolday design system

The component library, its import layers and its rules are in
[poolday-ui-architecture.md](poolday-ui-architecture.md), the canonical contract. This section
covers the CSS beneath the components and how to choose and lay out controls. The CSS is built in
three layers, and each layer uses only the one below it.

- **Tokens** (`apps/poolday/styles/poolday/tokens.css`) are values: a few small scales
  (size, page spacing, radius, border, type, alpha, motion durations and easings) and the
  semantic values each theme maps (`--pool-color-page`, `--pool-color-muted`,
  `--pool-shadow-raised`). A value used once inside one primitive (a stacking order, an
  angle, a scale step, a dash length) is written in that primitive, not made a token.
  Only primitives read tokens.
- **Primitives** (`primitives/*.css`) are the building blocks, written as classes
  that consume tokens: surfaces, cards, wells, dividers, buttons, fields, switches,
  segmented controls, chips, badges, disclosures, stacks, rows, columns, gaps, text styles,
  prose, bars and the brand mark. Layout is a primitive too: spacing comes from
  `pool-stack`, `pool-row`, `pool-columns` and the `pool-gap-*` steps.
- **Compositions** are the imperative UI screens in `apps/poolday-ui`, made only of
  `@reploid/poolday-ui` components. They have no stylesheet: reuse an existing primitive
  whenever it expresses the interaction, and add a primitive or variant when the shared library
  lacks the needed semantics or accessible behavior (even if one screen needs it first). External compositions (such as Daily's
  `server/daily/site/style.css`) carry their own ratchet baseline in `layers.json`
  (`externalCompositions`) enforced by `npm run verify:pool:css`.

`apps/poolday/pool-entry.html` loads only these layers, in the order `layers.json` lists, and
its root carries `class="pool-page"` so the page shell uses the same tokens.
Zero and X have their own pages (`self/zero.html`, `self/x.html`) and use the
[RD design system](#rd-design-system-zero-and-x), which shares no token, class or file with
Poolday; `rd.css` and `boot.css` are scoped to stop at `.pool-home`.

| Primitive | Classes |
|-----------|---------|
| Surfaces | `pool-surface` (internal overlay material), `pool-card` (padded panel), `pool-well` (inset), `pool-divider`, `pool-list` |
| Controls | `pool-button` with `btn-primary`, `btn-ghost`, `pool-icon`; `pool-input`, `pool-bare`, `pool-file`, `pool-switch`, `pool-chip`, `pool-disclosure` |
| Layout | `pool-stack`, `pool-row` (`pool-row-between`, `pool-row-end`), `pool-columns`, `pool-gap-xs` to `pool-gap-xl`, `pool-grow` |
| Text | `pool-title`, `pool-heading`, `pool-subheading`, `pool-body`, `pool-small`, `pool-caption`, `pool-label`, `pool-muted`, `pool-mono`, `pool-facts`, `pool-plain`, `pool-prose` |
| Feedback | `pool-bar`, `pool-dot`, `pool-reveal` with `pool-reveal-host`, `pool-glass`, `pool-glass-focus`, `pool-activity-edge` |
| Choices and rows | `pool-options` (+ `pool-options-multi`) of `pool-option`, `pool-option-mark`, `pool-option-fix`; `pool-segmented` of `label.pool-segment`; `pool-toggle-row`; `pool-action-row`; `pool-row-text`, `pool-row-title`, `pool-row-status`, `pool-row-segments`; `pool-icon-box` (`pool-icon-box-sm`) |
| Status and space | `pool-status-line`, `pool-reserve`, `pool-badge`, `pool-tone-ready`, `pool-tone-pending`, `pool-tone-unavailable`, `pool-visually-hidden` |
| Sections | `pool-section`, `pool-section-title`, `pool-section-note`, `pool-group`, `pool-disclosure-quiet` |
| Dialog shell | `pool-dialog` (+ `pool-dialog-fixed`), `pool-dialog-header`, `pool-dialog-body`, `pool-dialog-footer` |

## RD design system (Zero and X)

RD is the design system of the Zero and X agent surfaces (`self/`). It is separate from Poolday:
Zero and X name no `pool-*` class or `--pool-*` token, and Poolday imports nothing from RD.
`npm run verify:rd:css` (in `npm run lint`, which CI runs) enforces both directions.

- **Bundle** (`self/styles/rd.css`, served at `/styles/rd.css`) holds tokens, primitives and
  components in that order inside `@layer rd { @scope (:root) to (.pool-home) { … } }`. The layer
  means any Zero or X stylesheet overrides RD whatever the specificity; the scope keeps RD out of
  Poolday markup. Tokens live only in the
  `:scope` block; every length, duration, colour and type value comes from a token, and
  component parameters are `--rd-param-*`.
- **Components in code** (`self/ui/rd-components.js`) build RD markup: buttons, badges, tones, status
  dots, spinners, notices, input groups, fields, disclosures, message rows and the boot shells.
  Zero (`self/zero/ui.js`), the X runtime (`self/ui/zero/`), the boot home (`self/ui/zero-home/`)
  and the boot loaders (`self/host/`) compose these; they do not write class strings for them.
- **Surface stylesheets** (`self/zero/style.css`, `self/styles/zero.css`, `self/styles/proto/`,
  `self/styles/boot.css`, ...) only arrange parts and read RD tokens. `self/styles/rd.json` lists
  each one with a literal-count ratchet; lower a baseline when a sheet is converted, and new
  sheets start at zero.
- A Zero capsule links the stylesheets its verified source carries (`linkCapsuleStyles` in
  `self/zero/boot.js`), so a saved capsule keeps the look it was built with.
- Capsules saved before the split import `ui/poolday-primitives.js`, `ui/poolday-control-contract.js`
  and `zero/poolday.css` by URL. Those files stay served, byte-frozen by sha256 in `rd.json`
  (`legacyCapsuleFiles`); no current source may import them.
- Baselines in `rd.json` only fall: the check fails if one rises above its value at the base
  revision (`origin/main`, or the previous commit on `main`; `RD_BASELINE_REF` overrides).
- The specimen page is `/x/design` (`self/x/design.html`).

| Layer | Classes |
|-------|---------|
| Type | `type-display`, `type-h1` to `type-h3`, `type-body`, `type-small`, `type-caption`, `type-label`, `type-ui`, `type-mono`, `muted` |
| Layout | `stack`, `row` (`row-between`, `row-end`, `row-nowrap`), `columns`, `gap-xxs` to `gap-xl`, `grow`, `page-main`, `truncate` |
| Surfaces | `surface` (material only), `panel` (with padding), `well` (inset), `border-*` |
| Status | `tone-ready`, `tone-pending`, `tone-error`, `tone-unavailable`; `badge`, `dot` (`dot-open`, `dot-pulse`, `dot-phase-*`), `spinner` with `spinner-ring`, `status-line`, `notice`, `sr-only` |
| Controls | `btn` (`btn-primary`, `btn-ghost`, `btn-prism`, `btn-op`), `input-group`, `input-bare`, `disclosure` (`disclosure-quiet`), `segmented-control`, `chip`, `tag` |
| Conversation | `conversation`, `transcript`, `transcript-log`, `message` (`message-user`), `message-text`, `composer`, `toolbar`, `output` |

### Choosing the right control

Pick the control from the kind of decision, never from the look. The components in
`@reploid/poolday-ui` (`packages/poolday-ui/src/choices.ts`, `rows.ts`) render each one.

| Decision | Control | Semantics |
|----------|---------|-----------|
| Exactly one of 2 to 4 modes, short labels (Appearance, route preference) | `SingleChoice` with `layout="segmented"` | `role="radiogroup"` of native radios |
| Exactly one of a list, or options that need a status line (Answer on, Who can read it) | `SingleChoice` (with `groups` for options under headings) | `role="radiogroup"` of native radios |
| Any number of independent options (sharing choices) | `MultiChoice` | `role="group"` of native checkboxes; add "select all" only when the options are alike and numerous |
| On or off, taking effect immediately (network answers, Share model files) | `Toggle` | `role="switch"` with `aria-checked` |
| Show or hide more detail | `Disclosure` | native `details` and `summary` |
| Do something, or go somewhere (a model to share, an app shortcut) | `ListItem` with `onPress` or `href`, or a `Button` | a button for an action, a link with a trailing chevron for a destination |

Buttons come in three weights: `btn-primary` for the one commitment on a surface,
plain `pool-button` (secondary) for other actions that change something, and
`btn-ghost` (quiet) for Cancel, Refresh, Retry and navigation. A dialog footer
puts its reason or status first, then Cancel, then the primary at the end.

### Rows and the alignment grid

Every interactive control (buttons, inputs, selects, disclosures, switches, icon actions) shares one
44px (`--pool-size-44`) touch-target floor, and every list row uses one grid: an icon slot (`pool-icon-box`, a centred
24px square holding a 20px icon), the text, and a
trailing slot for the check, switch, fix or chevron. The text is a title
(`pool-row-title`, 14px `--pool-text-sm`) over one status line (`pool-row-status`, 12px `--pool-text-xs` floor). Rows are at least
56px (`--pool-size-56`) tall, so rows in one list line up whatever their state. Icons are always centred in
their box, never placed on a text baseline. Longer explanations go in a
`pool-caption` after the row or in a disclosure, not in the row.

Spacing inside rows, lists and dialogs uses the size scale directly
(`--pool-size-2` to `--pool-size-24`). Only the page gap and the page gutter
have named spacings, `--pool-space-page-gap` and `--pool-space-page-gutter`,
because they are the two that shrink on phones.

### Panels: sections, groups and one type scale

A panel is a column of sections. Each section has a small uppercase title
(`pool-section-title`), one group of rows on a quiet film (`pool-group`, rows
separated by hairlines) and, when needed, a note below (`pool-section-note`).
Never box a group twice: inside a group, a disclosure is `pool-disclosure-quiet`,
a row with a trailing chevron. The type scale in a panel is: panel title
`pool-heading`, section title, row title (`pool-row-title`), status and notes.

Each panel has at most one primary button, for its main commitment. Form submits
inside a panel are secondary. Developer details (peer IDs, rooms, digests,
protocol words) sit behind a quiet disclosure named for experts or "Details";
the visible path uses plain words, such as scanning or pasting a pairing link.

Status colour is reserved for a dot or badge: `pool-tone-ready` (green),
`pool-tone-pending` (amber) and `pool-tone-unavailable` (an outline). Text
carries the state too, so colour is never the only signal.

Empty states say what is missing and the next action, in one sentence.

### Unavailable options: disabled with a reason

An option that cannot work right now is either left out or shown disabled with
its reason in its own status line, which stays visible in the same muted style as every other row's status (only the title dims). When
something can fix it, the row shows the fix in its trailing slot: a button for an
action, or a link to the Computers or Settings view, which closes the dialog. Never
leave a primary button disabled without a reason beside it in the footer.

Choices come from what is possible, not from static lists. The availability rules
live in `apps/poolday/ui/pool-home/choice-availability.js`, and
`tests/unit/choice-availability.test.js` checks them. Choices that depend on each
other update together. A dependent choice may move to a stricter privacy preset
on its own, but it never moves to a weaker one without the person choosing that
preset.

### Status text and layout stability

Status that comes and goes uses `pool-status-line`: a hidden or empty status
keeps its line, so the surrounding rows never move. Alternative texts for the
same place can share one cell in `pool-reserve`, where the tallest sets the
height; text that only repeats a chosen row belongs in a collapsed disclosure
instead. Badges have a fixed height and never wrap.

Dialogs use the `Dialog` shell: a fixed header (title and Close), a
scrolling body and a pinned footer. A dialog whose body shows live data
(discovery, download checks) adds `pool-dialog-fixed`, which sets its height at
first paint. On narrow screens every dialog becomes a bottom sheet with the same
structure. `tests/e2e/cuj-01-first-visit-and-mesh.spec.js` checks that each dialog
and panel keeps its box while data loads and while choices change, and that row
icons and text are centred within 1 px.


Use links for URL-backed destinations (Mesh, Jobs, Chat, Settings); use buttons
for actions (New thread, Send), toggles and opening bounded choices. Toolbar links
and actions share the quiet `btn-ghost` treatment. Reserve `btn-primary` for the
main commitment; a static status uses `pool-badge`, not an action chip. Starter
prompts use `button.pool-chip`, with a subtle border and no raised button shadow.
Legacy `.btn` and `.panel` markup aliases the control/card recipes; do not add
another material definition or use those aliases in new components.

Mesh owns connection, reported hardware, answering requests, serving limits
and contribution history. Settings owns preferences, storage and file sharing,
permissions and account controls. Conversation inspection owns the answer's recorded
route and usage; available computers are a separate observation. Mesh, Jobs, Chat and Settings share the desktop header; at phone widths the same links
lie along the bottom edge, clear of the home indicator, and leave while the keyboard is open. Chat's Threads
open from its own header. Conversation Details opens alongside Chat on desktop and in a sheet on phones. Model selection and destructive confirmation use dialogs.

The bottom-centered composer contains one row of Attach, optional Search, Model,
Context and Send/Stop controls beneath the text. Outside it, show only actionable
status or progress. Reuse existing semantic tokens; token count alone is not a
reason to rename the public CSS contract.

```html
<section class="pool-card pool-stack pool-gap-sm">
  <h2 class="pool-heading">Model</h2>
  <p class="pool-small pool-muted">A new model starts a new thread.</p>
  <div class="pool-row pool-row-end">
    <button class="pool-button" type="button">Cancel</button>
    <button class="pool-button btn-primary" type="button">Start</button>
  </div>
</section>
```

The look is Chroma-Prism in dark and Dichroic-Silica in light: translucent glass
surfaces (`--pool-surface-backdrop`), a 1px chromatic split in `--pool-shadow-raised`,
spectral glass edges, and the page's dot grid over an ambient spectrum
(`--pool-surface-page`). Nothing moves while idle; motion marks observed activity.

Use behavior as the criterion for shared UI components: reuse an existing primitive when it
expresses the interaction, and add a primitive or variant when the shared library lacks the
needed semantics or accessible behavior, even if one screen needs it first. Scripts write
only custom properties to inline styles; a measured height or a share becomes a
`--pool-param-*` that a rule consumes.

`npm run verify:pool:css` checks the layer manifest, external compositions (such as Daily), and
both entry paths. It also checks token references, structural-only literals and product inline
styles. `tests/e2e/cuj-02-ask-and-models.spec.js` covers the conversation screen in both themes and
at narrow widths.

The live catalog is `/design`; what it shows is described in
[poolday-ui-architecture.md](poolday-ui-architecture.md#the-design-page).

*Last updated: December 2026*
