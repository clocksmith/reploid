# Core Modules

Purpose: Foundational runtime modules for bootstrap storage, agent loop, and shared utilities.

## Scope

- Bootstrap storage and state, from the `tabula` level.
- The minimal agent core (agent loop, model client, tool runner, persona and context
  management), from the `capsule` and `spark` levels.
- Core services that higher levels use: verification, memory, workers and schema validation.

## Modules and genesis levels

Which module loads at which level, and where each file lives:
[genesis levels](../../docs/system-architecture.json#3-genesis-levels-configgenesis-levelsjson).

## Related

- [Blueprint 0x000002: Application Orchestration](../blueprints/0x000002-application-orchestration.json)
