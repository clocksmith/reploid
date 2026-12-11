# CATSCAN: Agent Tools

Parent: [Browser Runtime](../CATSCAN.md)

## Target

Expose bounded, schema-defined operations that agents can invoke without bypassing verification, staging, or promotion controls.

## Authority
- Owns model-visible tool schemas and the behavior of individual tool operations.
- Does not own core execution policy, application authority, or direct promotion approval.

## Scope

- Includes this directory and unchartered descendants.

## Contracts

Inputs:
- Tool execution contracts from [ToolRunner](../core/tool-runner.js).
- Promotion mechanics from [Promote.js](Promote.js).

Outputs:
- Staged tools through [CreateTool.js](CreateTool.js).
- Explicit mutation requests through file-operation tools.

## Invariants
- Tool inputs are validated before side effects.
- Creating or editing a tool cannot silently promote it.
- Every tool write, whatever its grant, refuses the Genesis snapshot (`/.genesis`), the logs (`/.logs`) and the modules that enforce them ([vfs-policy.js](../config/vfs-policy.js)); Promote quarantines a change to those modules and installs anything else the instance approves.
- Errors and denied operations remain explicit results.

## Acceptance
- Tool creation and promotion enforce staging, validation, and governed activation.
- Evidence: [CreateTool tests](../../tests/unit/tools/create-tool.test.js), [Promote tests](../../tests/unit/tools/promote.test.js) and [instance boundary tests](../../tests/unit/instance-boundary.test.js).

## Non-goals
- Treating tool availability or invocation counts as capability improvement.

## Freedom
Any mechanism is permitted if it preserves these boundaries and passes the acceptance evidence.
