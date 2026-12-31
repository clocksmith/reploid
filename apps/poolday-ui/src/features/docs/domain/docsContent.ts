export type DocSection = {
  readonly id: string;
  readonly label: string;
  readonly markdown: string;
};

export const DOC_PAGE_COPY = {
  title: 'Developer Guide',
  lede: 'Architecture, browser WebGPU inference contracts, privacy scopes, contributor workflows, and the zero-dependency UI layer powering replo.id.',
  navLabel: 'Developer guide sections',
  theme: 'Theme',
  dark: 'Dark',
  light: 'Light',
  openApp: 'Open Reploid',
  openDesign: 'Design system',
  openSource: 'GitHub docs',
  copy: 'Copy',
  copied: 'Copied',
} as const;

export const DOC_SECTIONS: readonly DocSection[] = [
  {
    id: 'overview',
    label: 'Overview & Architecture',
    markdown: `Reploid coordinates peer discovery, explicit disclosure consent, and verified execution; Doppler owns model math and tokenization; \`@reploid/poolday-ui\` renders layered primitive DOM without a runtime framework.

- **Requester API:** \`@reploid/core/inference\` (\`resolveRoute\` and \`execute\` ports shared by the browser tab and the Node server's CLI and HTTP API).
- **Inference boundary:** \`doppler.generation-event/v1\` scoped sessions running over WebGPU and OPFS.
- **Peer transport:** WebRTC DataChannel envelopes with signed receipts and explicit disclosure rules.
- **UI stack:** \`@reploid/poolday-dom\` + \`@reploid/poolday-ui\` backed strictly by CSS layers (\`tokens -> primitives -> compositions\`).

| Layer | Owner | Responsibility |
| --- | --- | --- |
| packages/poolday-dom | DOM runtime | Scoped listeners, signals, slots, keyed lists, zero framework runtime |
| packages/poolday-ui | Design primitives | Buttons, choices, drawers, dialogs, wordmark, prose, and readouts |
| apps/poolday-ui | Product shell | Workspace routes, chat, computers, settings, design system, and docs |
| apps/poolday/host | Host decisions | Conversation state, model selection, OPFS custody, WebRTC coordination |
| Doppler runtime | Execution engine | Chat templates, tokenization, WebGPU kernels, completion accounting |`,
  },
  {
    id: 'quick-start',
    label: 'Quick Start & Local Workflow',
    markdown: `Requesters need only a modern browser and connectivity to eligible participants. WebGPU and OPFS storage are required only on browsers contributing local execution or prepared weights.

### Start the local server

\`\`\`sh
npm install
npm start
# Workspace: http://localhost:8000
# Developer guide: http://localhost:8000/docs
# Design system: http://localhost:8000/design
\`\`\`

### Rebuild and verify frontend changes

After editing files under \`packages/poolday-ui\`, \`apps/poolday-ui\`, or \`apps/poolday/styles\`, rebuild the split bundles and ownership inventory and run the verification suite:

\`\`\`sh
npm run build:browser-bundle
npm run build:ownership-inventory
npm run verify:poolday-ui
npm run verify:pool:css
npm run test:poolday-ui
npm run test:e2e:ui
\`\`\`

Automatic model choice follows prepared peer availability as computers arrive or depart. Explicit model picks stay pinned across reloads and threads until you change them.`,
  },
  {
    id: 'inference-api',
    label: 'Inference & Streaming API',
    markdown: `Ordinary chat surfaces consume one ordered event stream contract (\`doppler.generation-event/v1\`). Text deltas await each consumer in sequence, and missing completion events, unknown event types, or mismatched accumulated output fail closed.

\`\`\`javascript
for await (const event of session.stream([{ role: 'user', content: prompt }], {
  ...generationOptions,
  signal,
})) {
  // event.type === 'phase'     -> 'preparing' | 'thinking' | 'writing'
  // event.type === 'text-delta'-> incremental bounded text
  // event.type === 'complete'  -> { outputText, completion? }
}
\`\`\`

- **Browser host port:** \`shared/host/chat-execution.js\`
- **CLI host port:** \`server/native-node-ask.js\`
- **HTTP host port:** \`server/text-requester.js\`
- **Stream validator:** \`shared/infrastructure/generation-completion.js\``,
  },
  {
    id: 'privacy-receipts',
    label: 'Privacy, Disclosure & Receipts',
    markdown: `Discovery, contribution, and disclosure are separate actions. Before pressing Send, the composer names both the destination computer kind and who can read the prompt.

| Scope | Where prompt runs | Disclosure rule |
| --- | --- | --- |
| This computer | Local browser WebGPU | Messages and attached text stay on this computer |
| Your computers | Paired personal hosts | Disclosed only to your explicitly paired owner devices |
| Shared computer | Public mesh contributor | Disclosed to verified eligible executors after Send consent |

Turning off **Network answers** in Settings stops new remote disclosures while leaving local execution unaffected. Pressing **Stop** cancels the identified attempt cleanly and preserves partial text separately from any subsequent **Retry** attempt.`,
  },
  {
    id: 'contributing',
    label: 'Contributing Compute & Files',
    markdown: `Devices contribute compute or verified model files independently through **Computers -> This computer** without coupling local OPFS storage custody to remote requests.

- **Answer requests:** Serves prepared compatible models while the workspace tab remains open.
- **Share model files:** Supplies verified cached OPFS pieces to eligible peers over WebRTC.
- **Pause all:** Suspends public answering and file sharing across reloads without removing cached weights.
- **Automatic downloads:** Configured under **Settings -> Storage**; turning it off leaves cached models ready under your chosen switches.`,
  },
  {
    id: 'modules-tools',
    label: 'Runtime Modules & Tools',
    markdown: `Runtime modules declare metadata and explicit dependencies in \`self/config/module-registry.json\`, while file-backed tools under \`self/tools/\` export a schema descriptor and async handler.

### Standard runtime module

\`\`\`javascript
const ExampleModule = {
  metadata: {
    id: 'ExampleModule',
    version: '1.0.0',
    genesis: { introduced: 'spark' },
    dependencies: ['Utils'],
    async: true,
    type: 'core',
  },
  factory: (deps) => ({
    init() {
      return Boolean(deps.Utils);
    },
  }),
};

export default ExampleModule;
\`\`\`

### File-based tool contract

\`\`\`javascript
async function call(args = {}, deps = {}) {
  return { ok: true, args, hasDeps: Boolean(deps) };
}

export const tool = {
  name: 'ExampleTool',
  description: 'Structured action contract for agent tool invocation.',
  inputSchema: { type: 'object', properties: {} },
  call,
};

export default call;
\`\`\``,
  },
  {
    id: 'ui-routes',
    label: 'UI Architecture & Routes',
    markdown: `Screens in \`apps/poolday-ui\` compose pure TypeScript primitives from \`@reploid/poolday-ui\` without JSX, VDOM, inline style properties, or raw design literals. Stylesheets load strictly in \`apps/poolday/styles/poolday/layers.json\` order.

| Route | Surface | Purpose |
| --- | --- | --- |
| / | Workspace Chat | Primary conversation workspace, model sheet, threads, and details |
| /network | Computers View | Local contribution switches, paired devices, and public mesh status |
| /docs | Developer Guide | Architecture, streaming contracts, privacy model, and CLI workflows |
| /design | Design System | Live token inspector, primitive catalogue, and compositions |
| /records | Recent Jobs | Execution records, verification receipts, and artifact downloads |
| /examples | Examples | Guided document search and sequence task demonstrations |
| /experiments | Experiments | Controlled multi-model evaluation and blind comparison studies |`,
  },
  {
    id: 'references',
    label: 'Repository Documentation',
    markdown: `Read the canonical specifications in the repository:

- [Quick Start Guide](https://github.com/clocksmith/reploid/blob/main/docs/QUICK-START.json) — local setup, conversations, and contributor workflow.
- [API & Stream Boundary Reference](https://github.com/clocksmith/reploid/blob/main/docs/API.json) — Doppler session stream, \`@reploid/core/inference\`, modules, and tools.
- [Confidential Execution Specification](https://github.com/clocksmith/reploid/blob/main/docs/confidential-execution.json) — scopes, receipts, and requester guarantees.
- [Poolday UI Architecture](https://github.com/clocksmith/reploid/blob/main/docs/poolday-ui-architecture.json) — layer contracts and design system index.
- [Specialist Route Documents](https://github.com/clocksmith/reploid/blob/main/docs/poolday/README.md) — peer envelopes, custody, and coordinator protocol.`,
  },
];
