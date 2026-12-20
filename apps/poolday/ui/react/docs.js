import{a as g}from"./chunks/chunk-T32JENOT.js";import"./chunks/chunk-EXGVNVVK.js";import"./chunks/chunk-QFYBFCFY.js";import"./chunks/chunk-Y4Z76AYL.js";import"./chunks/chunk-XNLDXEXB.js";import"./chunks/chunk-QQ75GUHE.js";import"./chunks/chunk-ZJQGQKPV.js";import"./chunks/chunk-VXMXRWKI.js";import"./chunks/chunk-S6LRYBG5.js";import"./chunks/chunk-FKYMOMTE.js";import"./chunks/chunk-KJXGHXGX.js";import"./chunks/chunk-YYSF5FBX.js";import{Ea as p,Ga as w,La as S,Ma as k,Pa as l,h as y,ia as v,ib as D,ja as b,ma as d,mb as P,na as f,nb as x,rb as T}from"./chunks/chunk-IN7IYPOF.js";import"./chunks/chunk-DDNLRHZX.js";import"./chunks/chunk-L56E3A6Q.js";import"./chunks/chunk-5KDRLXUX.js";import"./chunks/chunk-VC46IEJQ.js";var o={title:"Developer Guide",lede:"Architecture, browser WebGPU inference contracts, privacy scopes, contributor workflows, and the zero-dependency UI layer powering replo.id.",navLabel:"Developer guide sections",theme:"Theme",dark:"Dark",light:"Light",openApp:"Open Reploid",openDesign:"Design system",openSource:"GitHub docs",copy:"Copy",copied:"Copied"},u=[{id:"overview",label:"Overview & Architecture",markdown:"Reploid coordinates peer discovery, explicit disclosure consent, and verified execution; Doppler owns model math and tokenization; `@reploid/poolday-ui` renders layered primitive DOM without a runtime framework.\n\n- **Requester API:** `@reploid/core/inference` (`resolveRoute` and `execute` ports shared by the browser tab and the Node server's CLI and HTTP API).\n- **Inference boundary:** `doppler.generation-event/v1` scoped sessions running over WebGPU and OPFS.\n- **Peer transport:** WebRTC DataChannel envelopes with signed receipts and explicit disclosure rules.\n- **UI stack:** `@reploid/poolday-dom` + `@reploid/poolday-ui` backed strictly by CSS layers (`tokens -> primitives -> compositions`).\n\n| Layer | Owner | Responsibility |\n| --- | --- | --- |\n| packages/poolday-dom | DOM runtime | Scoped listeners, signals, slots, keyed lists, zero framework runtime |\n| packages/poolday-ui | Design primitives | Buttons, choices, drawers, dialogs, wordmark, prose, and readouts |\n| apps/poolday-ui | Product shell | Workspace routes, chat, computers, settings, design system, and docs |\n| apps/poolday/host | Host decisions | Conversation state, model selection, OPFS custody, WebRTC coordination |\n| Doppler runtime | Execution engine | Chat templates, tokenization, WebGPU kernels, completion accounting |"},{id:"quick-start",label:"Quick Start & Local Workflow",markdown:`Requesters need only a modern browser and connectivity to eligible participants. WebGPU and OPFS storage are required only on browsers contributing local execution or prepared weights.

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

Automatic model choice follows prepared peer availability as computers arrive or depart. Explicit model picks stay pinned across reloads and threads until you change them.`},{id:"inference-api",label:"Inference & Streaming API",markdown:"Ordinary chat surfaces consume one ordered event stream contract (`doppler.generation-event/v1`). Text deltas await each consumer in sequence, and missing completion events, unknown event types, or mismatched accumulated output fail closed.\n\n```javascript\nfor await (const event of session.stream([{ role: 'user', content: prompt }], {\n  ...generationOptions,\n  signal,\n})) {\n  // event.type === 'phase'     -> 'preparing' | 'thinking' | 'writing'\n  // event.type === 'text-delta'-> incremental bounded text\n  // event.type === 'complete'  -> { outputText, completion? }\n}\n```\n\n- **Browser host port:** `apps/poolday/host/chat-execution.js`\n- **CLI host port:** `server/native-node-ask.js`\n- **HTTP host port:** `server/text-requester.js`\n- **Stream validator:** `shared/infrastructure/generation-completion.js`"},{id:"privacy-receipts",label:"Privacy, Disclosure & Receipts",markdown:`Discovery, contribution, and disclosure are separate actions. Before pressing Send, the composer names both the destination computer kind and who can read the prompt.

| Scope | Where prompt runs | Disclosure rule |
| --- | --- | --- |
| This computer | Local browser WebGPU | Messages and attached text stay on this computer |
| Your computers | Paired personal hosts | Disclosed only to your explicitly paired owner devices |
| Shared computer | Public mesh contributor | Disclosed to verified eligible executors after Send consent |

Turning off **Network answers** in Settings stops new remote disclosures while leaving local execution unaffected. Pressing **Stop** cancels the identified attempt cleanly and preserves partial text separately from any subsequent **Retry** attempt.`},{id:"contributing",label:"Contributing Compute & Files",markdown:`Devices contribute compute or verified model files independently through **Computers -> This computer** without coupling local OPFS storage custody to remote requests.

- **Answer requests:** Serves prepared compatible models while the workspace tab remains open.
- **Share model files:** Supplies verified cached OPFS pieces to eligible peers over WebRTC.
- **Pause all:** Suspends public answering and file sharing across reloads without removing cached weights.
- **Automatic downloads:** Configured under **Settings -> Storage**; turning it off leaves cached models ready under your chosen switches.`},{id:"modules-tools",label:"Runtime Modules & Tools",markdown:`Runtime modules declare metadata and explicit dependencies in \`self/config/module-registry.json\`, while file-backed tools under \`self/tools/\` export a schema descriptor and async handler.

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
\`\`\``},{id:"ui-routes",label:"UI Architecture & Routes",markdown:`Screens in \`apps/poolday-ui\` compose pure TypeScript primitives from \`@reploid/poolday-ui\` without JSX, VDOM, inline style properties, or raw design literals. Stylesheets load strictly in \`apps/poolday/styles/poolday/layers.json\` order.

| Route | Surface | Purpose |
| --- | --- | --- |
| / | Workspace Chat | Primary conversation workspace, model sheet, threads, and details |
| /network | Computers View | Local contribution switches, paired devices, and public mesh status |
| /docs | Developer Guide | Architecture, streaming contracts, privacy model, and CLI workflows |
| /design | Design System | Live token inspector, primitive catalogue, and compositions |
| /records | Recent Jobs | Execution records, verification receipts, and artifact downloads |
| /examples | Examples | Guided document search and sequence task demonstrations |
| /experiments | Experiments | Controlled multi-model evaluation and blind comparison studies |`},{id:"references",label:"Repository Documentation",markdown:`Read the canonical specifications in the repository:

- [Quick Start Guide](https://github.com/clocksmith/reploid/blob/main/docs/QUICK-START.md) \u2014 local setup, conversations, and contributor workflow.
- [API & Stream Boundary Reference](https://github.com/clocksmith/reploid/blob/main/docs/API.md) \u2014 Doppler session stream, \`@reploid/core/inference\`, modules, and tools.
- [Confidential Execution Specification](https://github.com/clocksmith/reploid/blob/main/docs/confidential-execution.md) \u2014 scopes, receipts, and requester guarantees.
- [Poolday UI Architecture](https://github.com/clocksmith/reploid/blob/main/docs/poolday-ui-architecture.md) \u2014 layer contracts and design system index.
- [Specialist Route Documents](https://github.com/clocksmith/reploid/blob/main/docs/poolday/README.md) \u2014 peer envelopes, custody, and coordinator protocol.`}];var C=[{value:"dark",title:o.dark},{value:"light",title:o.light}],O={copy:o.copy,copied:o.copied};function I(t,e){return p({gap:"md",data:{"data-doc-section":e.id},children:[S(),d({variant:"title",as:"h2",id:e.id,children:e.label}),T({markdown:e.markdown,copyLabels:O},t)]})}function L(t,e){let a=D({layout:"segmented",label:o.theme,value:t,onChange:e,options:C,data:{"data-docs-theme":!0}});return{element:p({gap:"md",children:[f(),d({variant:"title",as:"h1",children:o.title}),d({muted:!0,children:o.lede}),w({gap:"sm",children:[l({variant:"quiet",label:o.openApp,href:"/",data:{"data-docs-open-app":!0}}),l({variant:"quiet",label:o.openDesign,href:"/design",data:{"data-docs-open-design":!0}}),l({variant:"quiet",label:o.openSource,href:"https://github.com/clocksmith/reploid/tree/main/docs",external:!0}),a.element]})]}),updateTheme(i){a.update({layout:"segmented",label:o.theme,value:i,onChange:e,options:C,data:{"data-docs-theme":!0}})}}}function A(t,e){let a=e,n=u.map(r=>({id:r.id,label:r.label})),i=P({items:n,current:n[0]?.id??null,onSelect:()=>{}}),s=x(n,r=>i.update({items:n,current:r,onSelect:s.select}),t);i.update({items:n,current:s.current,onSelect:s.select});let c=L(e.theme,r=>a.onTheme(r)),m=k({navLabel:o.navLabel,nav:i.element,children:[c.element,...u.map(r=>I(t,r))]}),h=b(t,{theme:e.theme,data:{"data-docs-page":!0},children:m});return{element:h.element,update(r){a=r,h.update({theme:r.theme,data:{"data-docs-page":!0},children:m}),c.updateTheme(r.theme)}}}function E(t){let e=g();t.onCleanup(()=>e.dispose());let a=s=>({theme:s,onTheme:c=>e.setChoice(c)}),n=A(t,a(e.getTheme()));return v(t,()=>{n.update(a(e.getTheme()))})(e),n.element}var R=document.getElementById("app");if(!R)throw new Error("Missing #app mount for the docs page");y(R,t=>E(t));
