// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { nativeCommand } from '../../server/native-node-commands.js';
import { shellCompletion } from '../../server/native-node-completion.js';

const catalog = {
  commands: ['ask', 'doctor', 'serve', 'split', 'completion'], models: ['2b', '35b'], splitModels: ['2b'],
  flags: ['--room', '--model', '--help'], askFlags: ['--room', '--model', '--help'],
  doctorFlags: ['--signaling-url', '--origin', '--help'],
};
const cases = {
  bash: `
_original_npx() { COMPREPLY=(untouched); }
complete -F _original_npx npx
SCRIPT
check() {
  COMP_WORDS=("$@")
  COMP_CWORD=$(($# - 1))
  _reploid_complete
  printf '%s\\n' "\${COMPREPLY[@]}"
}
check npx reploid doctor --
check reploid split 2b --stage ''
check reploid ask --room example 3
check npx other ''
`,
  zsh: `
autoload -Uz compinit; compinit -D
_original_npx() { print untouched; }
compdef _original_npx npx
SCRIPT
check() {
  local -a words=("$@")
  local CURRENT=$# PREFIX="$argv[-1]"
  _reploid_complete
}
compadd() { shift; local word; for word; do if [[ "$word" == "$PREFIX"* ]]; then print -r -- "$word"; fi; done; }
check npx reploid doctor --
check reploid split 2b --stage ''
check reploid ask --room example 3
check npx other ''
`,
  fish: `
complete -c npx -f -a untouched -n 'string match -q other -- (commandline -opc)[2]'
SCRIPT
complete -C 'npx reploid doctor --'
complete -C 'reploid split 2b --stage '
complete -C 'reploid ask --room example 3'
complete -C 'npx other '
`,
};

for (const [shell, commands] of Object.entries(cases)) {
  const available = spawnSync(shell, ['--version']).status === 0;
  it.skipIf(!available)(`completes the bundled catalog, stages and relevant flags in ${shell} and preserves other npx completions`, () => {
    const script = commands.replace('SCRIPT', () => shellCompletion(shell, catalog));
    const args = { bash: ['--noprofile', '--norc'], zsh: ['-f'], fish: ['--no-config'] }[shell];
    const result = spawnSync(shell, args, { input: script, encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim().split('\n').sort()).toEqual(['--help', '--origin', '--signaling-url', '0', '1', '35b', 'auto', 'untouched'].sort());
  });
}

it('keeps ask/peers/serve completion flags aligned with nativeCommand and treats --show-thinking as boolean', () => {
  const bashScript = nativeCommand(['completion', 'bash']).text;
  const check = `
${bashScript}
check() {
  COMP_WORDS=("$@")
  COMP_CWORD=$(($# - 1))
  _reploid_complete
  printf '%s\\n' "\${COMPREPLY[@]}"
}
echo "---ASK---"
check reploid ask --
echo "---ASK-THINKING---"
check reploid ask --show-thinking 27
echo "---PEERS---"
check reploid peers --
echo "---SERVE---"
check reploid serve --
echo "---SPLIT---"
check reploid split 27b --
echo "---PLANS---"
check reploid split 27b --plan ''
echo "---THREE---"
check reploid split 27b --plan three --stage ''
echo "---POOLED---"
check reploid split 27b --plan=pooled --partition-index ''
`;
  const result = spawnSync('bash', ['--noprofile', '--norc'], { input: check, encoding: 'utf8' });
  expect(result.status, result.stderr).toBe(0);
  const sections = Object.fromEntries(result.stdout.split(/---([A-Z-]+)---\n/).slice(1).reduce((acc, part, idx, arr) => {
    if (idx % 2 === 0) acc.push([part, arr[idx + 1].trim().split('\n').filter(Boolean)]);
    return acc;
  }, []));
  expect(sections.ASK).toContain('--timeout-ms');
  expect(sections.ASK).toContain('--room-token');
  expect(sections.ASK).toContain('--show-thinking');
  expect(sections['ASK-THINKING']).toContain('27b');
  expect(sections.PEERS).toContain('--plan');
  expect(sections.PEERS).toContain('--room-token');
  expect(sections.SERVE).not.toContain('--plan');
  expect(sections.SERVE).not.toContain('--prefill-token-chunk-size');
  expect(sections.SPLIT).toContain('--prefill-token-chunk-size');
  expect(sections.SPLIT).toContain('--max-gpu-buffer-bytes');
  expect(sections.PLANS).toEqual(expect.arrayContaining(['pooled', 'three']));
  expect(sections.THREE).toEqual(['0', '1', '2', 'auto']);
  expect(sections.POOLED).toEqual(['0', '1', 'auto']);
});

it('completes the jobs subcommands and their flags, and prints their help without running one', () => {
  expect(nativeCommand(['help', 'jobs']).text).toContain('provide --allow REQUESTER_ID');
  expect(nativeCommand(['jobs', '--help'])).toEqual(nativeCommand(['help', 'jobs']));
  expect(nativeCommand(['jobs', 'read', 'job-1'])).toEqual({ jobs: ['read', 'job-1'] });
  const complete = (...words) => spawnSync('bash', ['--noprofile', '--norc'], { encoding: 'utf8', input: `${nativeCommand(['completion', 'bash']).text}
COMP_WORDS=(${words.map(word => `"${word}"`).join(' ')}); COMP_CWORD=${words.length - 1}; _reploid_complete; printf '%s\\n' "\${COMPREPLY[@]}"` }).stdout.trim().split('\n');
  expect(complete('reploid', 'jobs', 'p').sort()).toEqual(['pair', 'provide']);
  expect(complete('reploid', 'jobs', 'submit', '--p').sort()).toEqual(['--port', '--provider', '--public-input']);
  expect(complete('reploid', 'checks', 'b')).toEqual(['browser']);
  expect(complete('reploid', 'checks', 'browser', '--res')).toEqual(['--resume']);
  expect(complete('reploid', 'checks', 'verify', '--e')).toEqual(['--expect']);
});
