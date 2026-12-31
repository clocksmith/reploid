export const participantOptions = Object.fromEntries(['model', 'model-directory', 'identity-file', 'rtc-module',
    'ws-module', 'gpu-module', 'execution-mode', 'partition-index', 'ordered-config', 'model-config', 'signaling-url', 'room', 'room-token', 'room-token-file', 'origin', 'cache-directory', 'cache-limit-gib', 'supply-limit-gib',
    'rtc-config-file', 'owner-policy', 'shader-cache-root', 'earning-config', 'readiness-log', 'step-timing-log', 'browser-search-profile', 'runtime-source-config'].map(key => [key, { type: 'string' }]).concat([
      ['adapter', { type: 'string', multiple: true }], ['supply-to', { type: 'string', multiple: true }], ['owner-pairing', { type: 'boolean', default: false }], ['web-search', { type: 'boolean', default: false }], ['no-browser-search', { type: 'boolean', default: false }], ['help', { type: 'boolean', default: false }], ['canonical', { type: 'boolean', default: false }], ['share-files', { type: 'boolean', default: false }], ['contribute', { type: 'boolean', default: false }], ['connect-only', { type: 'boolean', default: false }]]));

participantOptions['no-share-files'] = { type: 'boolean', default: false };
participantOptions['no-relay'] = { type: 'boolean', default: false };
participantOptions['gpu-keep-awake'] = { type: 'boolean', default: false };
participantOptions['gpu-keep-awake-ms'] = { type: 'string' };
participantOptions['gpu-fewer-polls'] = { type: 'boolean', default: false };
participantOptions['send-follow-ups'] = { type: 'boolean', default: false };
participantOptions['upgrade-socket'] = { type: 'string' };
participantOptions['introductions'] = { type: 'string' };
// A catalog row's further pinned plan, by name (`partitionPlans`); the row's default plan when absent.
participantOptions['plan'] = { type: 'string' };
participantOptions['prefill-token-chunk-size'] = { type: 'string' };
participantOptions['max-gpu-buffer-bytes'] = { type: 'string' };

export const partitionOnlyFlags = Object.freeze(['--partition-index', '--plan', '--ordered-config', '--canonical',
  '--readiness-log', '--step-timing-log', '--gpu-keep-awake', '--gpu-keep-awake-ms', '--send-follow-ups', '--prefill-token-chunk-size', '--max-gpu-buffer-bytes']);

export function isPartitionIndex(value) {
  return value === 'auto' || /^(0|[1-9][0-9]*)$/.test(value) && Number.isSafeInteger(Number(value));
}

export function nativeWeightSupplyMode(values) {
  if (values['no-share-files'] && values['share-files']) throw Error('Choose --share-files or --no-share-files.');
  if (values['share-files']) return 'explicit';
  if (values.contribute && !values['connect-only'] && !values['no-share-files'] && !values['owner-pairing']
    && !values['model-config'] && !values['runtime-source-config']) return 'default';
  return 'off';
}

export const participantHelp = `Reploid native participant (Node 22.13 or newer)
Usage: reploid-participant --connect-only|--share-files|--contribute
  --model <catalog id> --model-directory <read-only weights directory>
  --identity-file <private state/identity.json>
  --web-search (use public Bing search and page extraction instead of browser Google search)
  --no-browser-search (opt out of default contributor Chrome Google search)
  --browser-search-profile <dedicated absolute directory> (override default profile beside --identity-file)
  --rtc-module @roamhq/wrtc --ws-module ws [--gpu-module webgpu]
  [--rtc-config-file <absolute private JSON path>] (expiring TURN credentials; reread on negotiation and heartbeat)
  [--introductions <absolute JSON path>] (your own computers, used to connect while the signaling server is down)
  [--no-relay] (skip the default replo.id TURN relay credentials; direct STUN connections only)
  [--cache-directory <verified piece cache>] [--signaling-url <ws(s) URL>]
  [--cache-limit-gib <GiB>] (disk limit of the piece cache; default 3; a part chosen with --partition-index auto must fit in it)
  [--room <namespace>] [--room-token-file <absolute path>] [--origin <allowed origin>]
  [--owner-pairing] (private whole-model host with desktop terminal approval)
  [--no-share-files] (serve a catalog model without offering verified files)
  [--upgrade-socket <absolute path>] (local control for a managed whole-model service)
  [--supply-limit-gib <GiB>] (lifetime file upload allowance for this cache; default 4)
  [--supply-to <peer:signing-identity>] (repeat to limit file grants to named computers)
  [--adapter <catalog adapter id>] (repeat to prepare exact catalog adapters with their base model)
  [--execution-mode partition|whole-model] (default: partition; never falls back;
     whole-model fills an incomplete --model-directory from verified peer pieces)
  [--partition-index NUMBER|auto] (zero-based stage in the selected plan; auto needs an ordered plan)
  [--plan <name>] (another pinned plan, such as pooled or three; every stage and the requester name the same one)
  [--prefill-token-chunk-size N] (cap tokens per prefill chunk on this partition contributor)
  [--max-gpu-buffer-bytes N] (lower this contributor's GPU buffer budget for any stage it serves)
  [--ordered-config <absolute JSON path>] (explicit stage assignment and ordered limits)
  [--model-config <absolute JSON path>] (pinned operator model and partition request; private rooms only)
  [--runtime-source-config <absolute JSON path>] (hash-pinned local Doppler source and bounded gather;
     private unsigned partition compute only; no file sharing, peer acquisition, adapters or earning)
  [--canonical] (requires explicit catalog generation and a capable installed runtime)
  [--owner-policy <absolute JSON path>] (owner schedule, memory, rate, power, temperature and foreground limits)
  [--earning-config <absolute JSON path>] (reploid.native-earning/v1: earning service, sign-in and contribution offers; needs --owner-policy)
  [--shader-cache-root <absolute directory>] (sealed Mesa shader cache; default: shader-cache beside the identity file)
  [--readiness-log <absolute JSONL path>] (appends readiness spans and stage admissions for scripts/capacity-utilization.js; needs --contribute)
  [--step-timing-log <absolute JSONL path>] (diagnostic: appends how long each step of a split model took on this computer; needs --contribute)
  [--gpu-keep-awake] (experimental: keeps this computer's GPU busy between the steps of a split model; may use more power; needs --contribute)
  [--gpu-keep-awake-ms N] (experimental: milliseconds between the signals of --gpu-keep-awake, 10 to 1000; default 50)
  [--gpu-fewer-polls] (experimental: Dawn checks less often whether the GPU is done, which avoids long pauses; needs --contribute)
  [--send-follow-ups] (experimental: sends three tiny messages after each send of a split model, so a lost packet is resent sooner; needs --contribute)

On POSIX, --room-token-file reads the private room token at startup from a regular
file owned by this user with mode 0600. One trailing newline is removed.
On Windows, use --room-token <join marker>. It exposes the token in process
arguments and prints a warning. Choose only one token option.

Catalog contributors offer verified files by default. Connect-only mode offers
nothing. Owner pairing and operator-defined models require explicit file sharing.
Compute requires --gpu-module. Missing assigned pieces use authenticated peers.
SIGINT/SIGTERM stop admission, settle work and release owned resources.
On Linux, --contribute compiles GPU pipelines into a private Mesa shader cache that is
sealed only after a complete stage preparation and reused only for the same runtime,
provider, driver and program; MESA_SHADER_CACHE_DIR must not be set by the caller.
Native GPU uses Metal on macOS and Vulkan elsewhere. Model and route qualification
is separate from backend selection; --help opens no provider.`;
