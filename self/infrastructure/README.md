# Infrastructure Modules

Purpose: Cross-cutting services for boot, runtime coordination, and observability.

## Scope

- Boot infrastructure such as dependency injection and the event bus.
- Support services for safety, rate limits, human approval, telemetry, audit and replay.
- Modules here span several genesis levels, from `tabula` to `substrate`.

## Modules and genesis levels

Which module loads at which level, and where each file lives:
[genesis levels](../../docs/system-architecture.json#3-genesis-levels-configgenesis-levelsjson).

## Related

- [Blueprint 0x000042: Dependency Injection Container](../blueprints/0x000042-dependency-injection-container.json)
- [Blueprint 0x00004F: Event Bus Infrastructure](../blueprints/0x00004F-event-bus-infrastructure.json)
