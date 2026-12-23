# Agent and VFS Architecture

**[Back to Main Project](../README.md)**

---

## Overview

This document describes the separate Zero/X agent substrate. For the computer
network and model execution, start with [concepts and code](glossary.md) and
[open mesh architecture](open-mesh-architecture.md).

REPLOID includes an internal browser-native environment for bounded recursive
self-improvement research without giving agents raw operating-system access.
Mutation is not an improvement claim. X requires a signed causal improvement
episode with a frozen baseline, paired evaluation, protected evaluator,
promotion decision, and generation rollback. See
[RSI improvement episodes](./rsi-improvement-episodes.md).

```
┌─────────────────────────────────────────────────────────────────┐
│                        BROWSER ORIGIN                           │
├─────────────────────────────────────────────────────────────────┤
│                                                                 │
│  ┌──────────────┐    ┌──────────────┐    ┌──────────────┐      │
│  │   Proto UI   │    │  Agent Loop  │    │   Workers    │      │
│  │  (ui/proto)  │◄──►│ (core/agent) │◄──►│ (WorkerMgr)  │      │
│  └──────────────┘    └──────────────┘    └──────────────┘      │
│         │                   │                   │               │
│         ▼                   ▼                   ▼               │
│  ┌─────────────────────────────────────────────────────────┐   │
│  │                     Tool Runner                          │   │
│  │            (dynamic loading, arena gating)               │   │
│  └─────────────────────────────────────────────────────────┘   │
│         │                   │                   │               │
│         ▼                   ▼                   ▼               │
│  ┌──────────────┐    ┌──────────────┐    ┌──────────────┐      │
│  │     VFS      │    │  Verification│    │    Audit     │      │
│  │  (IndexedDB) │    │    Worker    │    │    Logger    │      │
│  └──────────────┘    └──────────────┘    └──────────────┘      │
│                                                                 │
└─────────────────────────────────────────────────────────────────┘
```

---

## Boot Sequence

### 1. Entry Point (`self/zero.html`, `self/x.html` + `entry/seed-vfs.js`)

Zero's page `self/zero.html` boots Zero on `/zero` (`self/zero/boot.js`), and X's page `self/x.html` boots X on
`/x` (`self/host/boot-x.js`, which continues in `self/kernel/boot.js` for an upgrade); `/` is the Poolday product,
whose pages load no substrate module. `self/entry/seed-vfs.js` forwards to
`self/host/seed-vfs.js`. The boot UI allows operators to configure:
- **Genesis Level**: `tabula` through `full`
- **Primary Reploid Launch**: attach a local executor, enable remote ring slots, or optionally unlock a sponsor access window
- **Research Connection Type**: direct cloud API, proxy server, or Doppler local model
- **Concurrency Limits**: Max workers, iteration caps
- **Goal Chips**: Pre-defined or custom goals

### 2. VFS-First Boot (`entry/seed-vfs.js` → `entry/start-app.js`)

On page load, the bootstrapper seeds the VFS and loads the boot UI. When "Awaken" is pressed:

1. **VFS Hydration**: Fetch `config/vfs-manifest.json` and write all listed `self/` files into IndexedDB
2. **VFS Module Loader**: Ensure `sw-module-loader.js` controls the page (VFS-only module serving)
3. **Boot from VFS**: Load `entry/start-app.js` from VFS and resolve the DI container
4. **Genesis Snapshot**: Capture pristine state for rollback
5. **Capsule or Runtime UI Mount**: Initialize the selected shell into `#app`
6. **WorkerManager Init**: Seed worker types and model roles
7. **Agent Loop Start**: Begin Think → Act → Observe cycle

Modules are imported from VFS based on `config/genesis-levels.json` for the selected genesis level.

### 3. Genesis Levels (`config/genesis-levels.json`)

[`self/config/genesis-levels.json`](../self/config/genesis-levels.json) is the source for the
levels, their order (`tabula`, `capsule`, `spark`, `reflection`, `cognition`, `substrate`,
`full`; each `extends` the previous one), their descriptions and their module lists. To print
the cumulative module count of each level:

```sh
node -e 'const L=require("./self/config/genesis-levels.json").levels;const all=k=>[...(L[k].extends?all(L[k].extends):[]),...L[k].modules];for(const k in L)console.log(k,all(k).length)'
```

Each level defines:
- `modules`: what that level adds to the one it extends. `moduleFiles` maps each module to
  its files.

[`module-inventory.json`](../self/config/module-inventory.json) lists every file with its owner
and imports (`npm run build:module-inventory`). Its paths are served paths: one URL tree overlays
`self/`, `shared/` and `apps/poolday/`, so a module listed under `core/` may live in
`shared/core/`. [The ownership inventory](ownership-inventory.md) gives each file's source.

The same config file also defines:
- `workerTypes`: Permission configurations
- `modelRoles`: Model assignments (orchestrator, fast, code, local)

---

## Core Modules

### `core/agent-loop.js`

The cognitive orchestrator implementing Think → Act → Observe:

```javascript
async run(goal) {
  // 1. Get system prompt from PersonaManager
  // 2. Record goal in context
  // 3. Loop: query LLM → parse tools → execute → observe
  // 4. Enforce breakers: iteration caps, timeouts, circuit breakers
}
```

**Key Features:**
- Multi-model support with consensus strategies (arena, majority vote)
- Both OpenAI-style native tool calls and text-based `TOOL_CALL:` parsing
- EventBus integration for UI reactivity
- Streaming support with tokens/sec tracking

### `core/vfs.js`

Virtual File System backed by IndexedDB:

- **Operations**: read, write, delete, list, stat
- **VFS Hydration**: Populate from `config/vfs-manifest.json` before boot
- **Snapshots**: GenesisSnapshot for offline rollback
- **Watchers**: EventBus events (`vfs:write`, `vfs:delete`)

Most module imports are intercepted by the service worker and served from VFS. The module loader is VFS-only after bootstrap, and VFS blob imports (tools and SubstrateLoader) bypass the service worker.

### `core/tool-runner.js`

Dynamic tool loading and execution:

- **Discovery**: Scan `/tools/` directory at init
- **Schema Registration**: Extract tool schemas for LLM
- **Permission Filtering**: Workers receive filtered tool lists
- **Arena Gating**: High-risk modifications can require arena consensus
- **Verification Pipeline**: Pre-flight checks before VFS writes

### `core/worker-manager.js`

Multi-agent orchestration:

```javascript
// Worker Types (from genesis-levels.json)
{
  "explore": { allowedTools: ["ReadFile", "ListFiles", "Grep", "Find"] },
  "analyze": { allowedTools: ["ReadFile", "ListFiles", "Grep", "FileOutline"] },
  "execute": { allowedTools: "*" }
}

// Model Roles
{
  "orchestrator": "Full-power model for main agent",
  "fast": "Lightweight model for simple tasks",
  "code": "Code-specialized model",
  "local": "WebLLM/Ollama for offline"
}
```

**Constraints:**
- Max concurrency (default 10)
- Flat hierarchy (workers cannot spawn workers)
- All actions flow through audit pipeline

### `core/llm-client.js`

Multi-provider abstraction:

| Provider | Mode | Notes |
|----------|------|-------|
| OpenAI | Cloud direct | GPT-4, etc. |
| Anthropic | Cloud direct | Claude models |
| Gemini | Cloud direct | Google models |
| Ollama | Local | Self-hosted models |
| WebLLM | Browser | WebGPU-accelerated |
| Transformers.js | Browser | ONNX Runtime Web |
| Proxy | Server | Via `server/proxy.js` |

### `core/persona-manager.js`

System prompt customization:

- Loads `/personas/config.json` and persists overrides in `/.memory/persona-overrides.json`
- Injects RSI-focused identity, tool-writing instructions
- Enforces CamelCase naming for tools
- Includes verification loop reminders and safety rules

### `core/response-parser.js`

Parses LLM output for tool calls:

- OpenAI-style JSON tool calls
- Text-based `TOOL_CALL: ToolName` fragments
- Handles multi-tool responses

---

## Infrastructure

### `shared/infrastructure/event-bus.js`

Pub/sub system for decoupled communication:

```javascript
EventBus.emit('agent:status', { state: 'RUNNING' });
EventBus.on('tool:file_written', (data) => { ... });
```

### `infrastructure/di-container.js`

Dependency injection for module resolution:

```javascript
const vfs = container.resolve('VFS');
const toolRunner = container.resolve('ToolRunner');
```

### `infrastructure/hitl-controller.js`

Human-in-the-loop oversight:

Modes and behavior table: see `substrate.md#hitl-modes`.

### `infrastructure/audit-logger.js`

Comprehensive execution logging:

- Tool calls with sanitized args
- Duration and success/failure
- Persisted to `/.logs/audit/YYYY-MM-DD.jsonl`

### `infrastructure/circuit-breaker.js`

Failure tracking and recovery:

- Track consecutive failures per tool
- Trip breaker after threshold
- Emit `circuit:open` (the error store records it as a warning)

### `infrastructure/rate-limiter.js`

API flood prevention with configurable limits.

---

## Safety Stack

### 1. VFS Containment

All file I/O is virtualized. No access to the underlying filesystem.

### 2. Service Worker Interception

Most ES6 imports are served from IndexedDB. A small allowlist always stays on network, and blob-imported VFS modules do not pass through the service worker.

### 3. Genesis Snapshots

Instant rollback to pristine state, works offline.

### 4. Verification Worker

Pre-flight checks in isolated Web Worker:
- Syntax validation
- Forbidden pattern detection (eval, Function, __proto__)
- Policy violation checks

### 5. Arena Gating

High-risk modifications require consensus:
- Multiple model candidates compete
- Only verified solutions commit
- Toggle via `localStorage.REPLOID_ARENA_GATING`

### 6. VFSSandbox

Test changes in disposable clone:

```javascript
const sandbox = await VFSSandbox.create();
await sandbox.apply(changes);
const valid = await sandbox.verify();
if (!valid) await sandbox.restore();
```

### 7. Circuit Breakers

Prevent runaway failures with automatic recovery.

### 8. HITL Controller

Human approval gates for sensitive operations.

For full security documentation, see [SECURITY.md](./SECURITY.md).

---

## UI Architecture

### Proto UI (`ui/proto/`)

The operator's control room:

```
┌─────────────────────────────────────────────────────────────┐
│  [History] [Reflections] [Status] [Workers] [Debug]         │
├─────────────────────────────────────────────────────────────┤
│                                                             │
│  ┌─────────────┐  ┌─────────────────────┐  ┌─────────────┐ │
│  │   Sidebar   │  │   VFS Content       │  │   Active    │ │
│  │   (Tabs)    │  │   Panel             │  │   Tab       │ │
│  │             │  │   - EditFile        │  │   Content   │ │
│  │             │  │   - Preview         │  │             │ │
│  │             │  │   - Diff            │  │             │ │
│  │             │  │   - Snapshots       │  │             │ │
│  └─────────────┘  └─────────────────────┘  └─────────────┘ │
│                                                             │
│  ┌─────────────────────────────────────────────────────────┐│
│  │  Workspace Header: Goal | Tokens | State | Workers      ││
│  └─────────────────────────────────────────────────────────┘│
└─────────────────────────────────────────────────────────────┘
```

### Tabs

| Tab | Content |
|-----|---------|
| **History** | LLM responses, tool calls/results, arena outcomes, streaming |
| **Reflections** | Learning entries with success/error coloring |
| **Status** | Agent state, token usage, model info, error list |
| **Workers** | Active/completed workers, per-worker logs, progress |
| **Improvement Episodes** | Objective, baseline comparison, algorithm impact, raw evidence, evaluator decision, promotion, rollback, and reflection |
| **Debug** | System prompt, conversation context, model config |

### EventBus Subscriptions

Proto subscribes to:
- `agent:status`, `agent:history`, `agent:stream`
- `tool:error`, `tool:file_written` (circuit-breaker trips reach the Status tab through the error store's `circuit:open` warning)
- `worker:spawned`, `worker:progress`, `worker:completed`
- `vfs:write`, `vfs:artifact`
- `reflection:added`
- `rsi:improvement-episode`

### Command Palette (Ctrl+K)

Quick commands: start/stop, export, clear history, refresh VFS, toggle panels.

---

## Tools Architecture

### Dynamic Loading

All tools loaded from `/tools/` at boot. No hardcoded tools.

[API.md](API.md#tool-surface) lists the built-in tools and the shape a tool file exports.
[`genesis-levels.json`](../self/config/genesis-levels.json) sets the level that adds each group: memory and
knowledge tools at `cognition`, workers at `substrate`, swarm tools at `full`.

---

## Key Principles

1. **Containment First**: Everything runs in browser sandbox
2. **Observable**: Full audit trail, UI instrumentation
3. **Recoverable**: Genesis snapshots, instant rollback
4. **Multi-Model**: Provider flexibility, cost optimization
5. **Self-Modifying**: RSI capability with gates
6. **Decoupled**: EventBus + DI for modularity

---

*Last updated: November 2026*
