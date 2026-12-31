# Cognition Modules

Purpose: Semantic and symbolic reasoning modules, including GEPA (Genetic-Pareto) prompt evolution.

## Scope

- The cognition API, the GEPA optimizer and its evaluation, reflection and selection steps.
- Semantic memory and embeddings (`semantic/`), symbolic reasoning (`symbolic/`), and
  episodic, prompt and hybrid-retrieval memory.
- Most modules here load from the `cognition` level up; some load only at `full`.

## Modules and genesis levels

Which module loads at which level, and where each file lives:
[genesis levels](../../../docs/system-architecture.json#3-genesis-levels-configgenesis-levelsjson).

## Related

- [Blueprint 0x00005F: Semantic Memory](../../blueprints/0x00005F-semantic-memory.json)
- [Blueprint 0x000060: Knowledge Graph](../../blueprints/0x000060-knowledge-graph.json)
- [Blueprint 0x000063: Cognition API](../../blueprints/0x000063-cognition-api.json)
- [Blueprint 0x000067: GEPA Prompt Evolution](../../blueprints/0x000067-gepa-prompt-evolution.json)
