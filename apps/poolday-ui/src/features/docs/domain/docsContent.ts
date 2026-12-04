export type DocCodeSample = {
  readonly label: string;
  readonly code: string;
};

export type DocTable = {
  readonly label: string;
  readonly columns: readonly string[];
  readonly rows: readonly (readonly string[])[];
};

export type DocCallout = {
  readonly tone: 'neutral' | 'ready' | 'pending';
  readonly text: string;
};

export type DocSectionContent = {
  readonly id: string;
  readonly label: string;
  readonly badge: string;
  readonly summary: string;
  readonly paragraphs: readonly string[];
  readonly facts?: readonly (readonly [string, string])[];
  readonly table?: DocTable;
  readonly codeSamples?: readonly DocCodeSample[];
  readonly callout?: DocCallout;
};

export type DocReferenceLink = {
  readonly title: string;
  readonly status: string;
  readonly href: string;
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
  openSource: 'GitHub repository',
  referencesTitle: 'Canonical repository documents',
} as const;

export const DOC_SECTIONS: readonly DocSectionContent[] = [
  {
    id: 'overview',
    label: 'Overview & Architecture',
    badge: 'Boundary contract',
    summary: 'Reploid coordinates peer discovery, privacy authorization, and verified execution; Doppler owns model math and tokenization; @reploid/poolday-ui renders pure primitive DOM.',
    paragraphs: [
      'Reploid separates coordination from model execution. Discovery, contributor admission, privacy consent, and receipt settlement live in the workspace host and peer protocol, while numerical execution runs through Doppler over WebGPU.',
      'The user interface is built on top of @reploid/poolday-dom (scoped reactive DOM without a VDOM) and @reploid/poolday-ui (strict layered components backed solely by CSS tokens and primitives).',
    ],
    facts: [
      ['Requester API', 'reploid/inference (resolveRoute + execute ports across browser, CLI, HTTP)'],
      ['Inference boundary', 'doppler.generation-event/v1 scoped sessions over WebGPU / OPFS'],
      ['Peer transport', 'WebRTC DataChannel envelopes with explicit disclosure and signed receipts'],
      ['UI stack', '@reploid/poolday-dom + @reploid/poolday-ui -> tokens -> primitives -> compositions'],
    ],
    table: {
      label: 'Layer ownership across Reploid',
      columns: ['Layer', 'Owner', 'Responsibility'],
      rows: [
        ['packages/poolday-dom', 'DOM runtime', 'Scoped listeners, signals, slots, keyed lists, zero framework runtime'],
        ['packages/poolday-ui', 'Design primitives', 'Accessible buttons, choices, drawers, dialogs, wordmark, readouts'],
        ['apps/poolday-ui', 'Product shell', 'Workspace routes, chat, computers, settings, design system, developer docs'],
        ['apps/poolday/host', 'Host decisions', 'Conversation state, model selection, local OPFS custody, WebRTC coordination'],
        ['Doppler runtime', 'Execution engine', 'Chat templates, tokenization, WebGPU kernels, completion accounting'],
      ],
    },
  },
  {
    id: 'quick-start',
    label: 'Quick Start & Local Workflow',
    badge: 'Local dev',
    summary: 'Run the local development server on port 8000, rebuild the imperative UI bundle, and verify architecture, CSS layers, unit suites, and browser CUJs.',
    paragraphs: [
      'Requesters only need a browser and connectivity to eligible participants. WebGPU and OPFS storage are required only on browsers contributing local model execution or prepared weights.',
      'After editing sources under packages/poolday-ui or apps/poolday-ui, rebuild the split ES module bundles and ownership manifests so local verification and hosting match.',
    ],
    codeSamples: [
      {
        label: 'Start local workspace server',
        code: 'npm install\nnpm start\n# Workspace: http://localhost:8000\n# Developer guide: http://localhost:8000/docs\n# Design system: http://localhost:8000/design',
      },
      {
        label: 'Rebuild and verify frontend changes',
        code: 'npm run build:browser-bundle\nnpm run build:ownership-inventory\nnpm run verify:poolday-ui\nnpm run verify:pool:css\nnpm run test:poolday-ui\nnpm run test:e2e:ui',
      },
    ],
    callout: {
      tone: 'neutral',
      text: 'Automatic model choice tracks prepared availability as peers arrive or depart. Explicit model picks stay pinned across reloads and threads until you switch.',
    },
  },
  {
    id: 'inference-api',
    label: 'Inference & Streaming API',
    badge: 'doppler.generation-event/v1',
    summary: 'All chat surfaces consume the same ordered event stream contract: phase updates, bounded text deltas, and one completion record that matches the accumulated output.',
    paragraphs: [
      'Ordinary chat calls Doppler through a scoped session. Text additions await each consumer in sequence, and missing completion, unknown events, or contradictory totals fail closed rather than leaking partial unverified state as completed output.',
      'The browser host (chat-execution.js), CLI runner (native-node-ask.js), and HTTP text requester (text-requester.js) implement identical requester semantics.',
    ],
    codeSamples: [
      {
        label: 'Doppler scoped streaming contract',
        code: "for await (const event of session.stream([{ role: 'user', content: prompt }], { ...generationOptions, signal })) {\n  // event.type === 'phase' -> 'preparing' | 'thinking' | 'writing'\n  // event.type === 'text-delta' -> bounded incremental token text\n  // event.type === 'complete' -> { outputText, completion? }\n}",
      },
    ],
    facts: [
      ['Browser host port', 'apps/poolday/host/chat-execution.js'],
      ['CLI host port', 'server/native-node-ask.js'],
      ['HTTP host port', 'server/text-requester.js'],
      ['Stream validator', 'shared/infrastructure/generation-completion.js'],
    ],
  },
  {
    id: 'privacy-receipts',
    label: 'Privacy, Disclosure & Receipts',
    badge: 'Fail-closed consent',
    summary: 'Discovery, contribution, and disclosure are separate actions. Every prompt names its destination and audience before Send authorizes transmission.',
    paragraphs: [
      'Before sending, the composer states both the execution location and who can read the prompt. Turning off Network answers in Settings immediately blocks new remote disclosures while leaving local execution unaffected.',
      'Completed and failed attempts retain separate execution details: hardware family, timing readouts (first token, step duration, throughput), token counts, and deterministic receipt identity.',
    ],
    table: {
      label: 'Privacy and audience scopes',
      columns: ['Scope', 'Where prompt runs', 'Disclosure rule'],
      rows: [
        ['This device', 'Local browser WebGPU', 'Messages and attached text stay on this device'],
        ['Your devices', 'Paired personal hosts', 'Disclosed only to your explicitly paired owner devices'],
        ['Shared computer', 'Public mesh contributor', 'Disclosed to verified eligible executors after Send consent'],
      ],
    },
    callout: {
      tone: 'ready',
      text: 'Pressing Stop cancels the identified attempt cleanly and preserves partial output separately from any subsequent Retry attempt.',
    },
  },
  {
    id: 'contributing',
    label: 'Contributing Compute & Files',
    badge: 'OPFS custody',
    summary: 'Devices contribute compute or verified model files independently through Computers -> This computer without coupling local cache custody to remote requests.',
    paragraphs: [
      'Answer requests and Share model files are independent controls. A device with verified model files cached in OPFS can serve pieces to peers even when it is not answering prompts, or pause all public activity at once.',
      'Settings -> Storage governs automatic background downloads. Turning automatic downloads off leaves already cached models ready under your chosen serving and file-sharing settings.',
    ],
    facts: [
      ['Answer requests', 'Serves prepared compatible models while the page remains active'],
      ['Share model files', 'Supplies verified cached pieces to eligible peers over WebRTC'],
      ['Pause all', 'Suspends public answering and file sharing across reloads'],
      ['Selective acquisition', 'Downloads only missing verified pieces when storage allowance permits'],
    ],
  },
  {
    id: 'modules-tools',
    label: 'Runtime Modules & Tools',
    badge: 'Self substrate',
    summary: 'Runtime modules register metadata and explicit dependencies in self/config/module-registry.json; file-backed tools expose JSON schemas and deterministic call handlers.',
    paragraphs: [
      'Reploid avoids hidden ambient globals across its runtime modules. Core and capability modules export metadata and a factory receiving explicit dependencies, while tools under self/tools/ export a schema descriptor and async handler.',
    ],
    codeSamples: [
      {
        label: 'Standard runtime module structure',
        code: "const ExampleModule = {\n  metadata: {\n    id: 'ExampleModule',\n    version: '1.0.0',\n    genesis: { introduced: 'spark' },\n    dependencies: ['Utils'],\n    async: true,\n    type: 'core',\n  },\n  factory: (deps) => ({\n    init() {\n      return Boolean(deps.Utils);\n    },\n  }),\n};\nexport default ExampleModule;",
      },
      {
        label: 'File-based tool export contract',
        code: "async function call(args = {}, deps = {}) {\n  return { ok: true, args, hasDeps: Boolean(deps) };\n}\nexport const tool = {\n  name: 'ExampleTool',\n  description: 'Structured action contract for agent tool invocation.',\n  inputSchema: { type: 'object', properties: {} },\n  call,\n};\nexport default call;",
      },
    ],
  },
  {
    id: 'ui-routes',
    label: 'UI Architecture & Routes',
    badge: 'Tokens -> Primitives -> Compositions',
    summary: 'Every screen in apps/poolday-ui composes primitives from @reploid/poolday-ui without direct DOM manipulation, raw colors, or inline layout constants.',
    paragraphs: [
      'Styles load in strict layer order from apps/poolday/styles/poolday/layers.json: tokens.css defines raw scales and dark/light semantic tokens, primitives/*.css map classes to tokens, and compositions arrange primitives only.',
      'Machine-checked boundaries (verify:poolday-ui and verify:pool:css) enforce unidirectional dependencies across domain, application, infrastructure, presentation, and composition layers.',
    ],
    table: {
      label: 'Served browser routes',
      columns: ['Path', 'Surface', 'Purpose'],
      rows: [
        ['/', 'Workspace Chat', 'Primary conversation workspace, model sheet, threads, details'],
        ['/network', 'Computers View', 'Local contribution switches, paired devices, public mesh status'],
        ['/docs', 'Developer Guide', 'Architecture, streaming contracts, privacy model, CLI & UI workflows'],
        ['/design', 'Design System', 'Live token inspector, primitive catalogue, and composition fixtures'],
        ['/records', 'Recent Jobs', 'Execution records, verification receipts, and artifact downloads'],
        ['/examples', 'Examples', 'Guided document search and sequence task demonstrations'],
        ['/experiments', 'Experiments', 'Controlled multi-model evaluation and blind comparison studies'],
      ],
    },
  },
];

export const DOC_REFERENCES: readonly DocReferenceLink[] = [
  {
    title: 'Quick Start Guide',
    status: 'docs/QUICK-START.md · Local setup, conversations, and contributor workflow',
    href: 'https://github.com/clocksmith/reploid/blob/main/docs/QUICK-START.md',
  },
  {
    title: 'API & Stream Boundary Reference',
    status: 'docs/API.md · Doppler session stream, reploid/inference, modules, and tools',
    href: 'https://github.com/clocksmith/reploid/blob/main/docs/API.md',
  },
  {
    title: 'Confidential Execution Specification',
    status: 'docs/confidential-execution.md · Scopes, receipts, and requester guarantees',
    href: 'https://github.com/clocksmith/reploid/blob/main/docs/confidential-execution.md',
  },
  {
    title: 'Poolday UI Architecture',
    status: 'docs/poolday-ui-architecture.md · Layer contracts and design system index',
    href: 'https://github.com/clocksmith/reploid/blob/main/docs/poolday-ui-architecture.md',
  },
  {
    title: 'Specialist Route Documents',
    status: 'docs/poolday/README.md · Peer envelopes, custody, and coordinator protocol',
    href: 'https://github.com/clocksmith/reploid/blob/main/docs/poolday/README.md',
  },
];
