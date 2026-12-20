# CATSCAN: Agent Core

Parent: [Browser Runtime](../CATSCAN.md)

## Target

Execute bounded agent cycles and tool calls under explicit verification and resource contracts.

## Authority
- Owns application adapters, prompts, context and protected activation policy.
- `packages/reploid/` owns reusable agent, VFS, tool and signed-episode implementations.
- Excludes Poolday admission, Zero objectives, X evaluation and product claims.

## Scope

- Includes this directory and unchartered descendants.

## Contracts

Inputs:
- Loop constraints and tool contracts.

Outputs:
- Auditable cycles and verified VFS mutations.
- Browser/VFS compatibility export ([change-passport.js](change-passport.js)) for the
  [shared Change Passport contract](../shared/change-passport/CATSCAN.md).

## Invariants
- Execution success is not output quality or causal improvement.
- Every improvement claim comes from a signed `rsi.improvement-episode/v1`
  chain binding frozen baseline, metrics, observations, generator, evaluator,
  promotion scope, negative evidence, effects, outcomes, reopening, ancestry,
  decision, and reflection.
- The [Change Passport adapter](../shared/change-passport/improvement-adapter.js) imports
  attributed Zero/X source evidence into a separate external ledger; it never
  imports reviewer, activation, outcome, reopening, or rollback authority.
- The [visual contract](../shared/change-passport/visual-change.js) exposes receipt contracts
  without importing review, acceptance, or effect authority.
- Mutations cannot bypass verification and promotion gates. The instance may change and approve its own gates and evaluators ([INTENT](../INTENT.md)) except the rollback and audit boundary: [tool-capabilities.js](tool-capabilities.js) and [promotion-policy.js](promotion-policy.js) refuse writes to `/.genesis`, `/.logs` and the boundary modules for every grant, `self:write` included.
- Failed, timed-out, or rejected work remains explicit.

## Acceptance
- Agent policy, tool execution, and VFS boundaries pass their tests.
- Evidence: [Change Passport tests](../../tests/unit/change-passport.test.js),
  [improvement adapter tests](../../tests/unit/change-passport-improvement-adapter.test.js),
  [visual workflow tests](../../tests/integration/visual-change-passport.test.js),
  [improvement episode tests](../../tests/unit/improvement-episode.test.js),
  [agent-loop policy tests](../../tests/unit/agent-loop-policies.test.js),
  [tool-runner tests](../../tests/unit/tool-runner.test.js), and
  [VFS tests](../../tests/integration/vfs.test.js).

## Non-goals
- Claiming recursive improvement from mutation, logging, or a single aggregate score.

## Freedom
Preserve boundaries and acceptance.
