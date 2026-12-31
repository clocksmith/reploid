# Capabilities

Purpose: Higher-level agent capabilities layered on top of the core runtime.

## Scope

Capabilities are organized by domain. None loads at the `tabula` level; the first ones
load at `reflection`.

| Subdirectory | Domain |
|--------------|--------|
| `reflection/` | Self-awareness and learning |
| `cognition/` | Semantic and symbolic reasoning, prompt evolution |
| `communication/` | Swarm and P2P collaboration |
| `performance/` | Monitoring and metrics |
| `system/` | Substrate management and Doppler tooling |
| `intelligence/` | Multi-model coordination |

## Modules and genesis levels

Which module loads at which level, and where each file lives:
[genesis levels](../../docs/system-architecture.json#3-genesis-levels-configgenesis-levelsjson).

## Related

- [Blueprint 0x000067: GEPA Prompt Evolution](../blueprints/0x000067-gepa-prompt-evolution.json)
- [Blueprint 0x000068: Hierarchical Memory](../blueprints/0x000068-hierarchical-memory-architecture.json)
