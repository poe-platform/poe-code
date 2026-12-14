# Agent Definitions Rust

Keep agent selection consistent across native launchers and configuration tools. This Rust catalog resolves names and aliases into the binary, paths, and capabilities needed to act on a supported coding agent.

Use its native bindings when a Rust-backed integration needs to reject an unsupported command or explain a misspelled agent name. One catalog supplies those decisions instead of separate agent tables in each consumer; this remains a private implementation.

```mermaid
flowchart LR
    Need["Agent name supplied by a user"] --> Work["Resolve aliases and check<br/>requested capability"]
    Work --> Result["Launch or configure the supported agent"]
```

## What you can do

| API                                                               | Use                                                                    |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `allAgents`, individual agent exports                             | Read labels, paths, binary names, colors and API shapes                |
| `resolveAgentId`                                                  | Resolve aliases and names case-insensitively                           |
| `parseAgentSpecifier`, `formatAgentSpecifier`, `normalizeAgentId` | Preserve inline model identifiers while normalizing agents             |
| `listAgentsWithCapability`, `agentSupportsCapability`             | Apply a shared command capability matrix                               |
| `formatAgentCapabilityError`                                      | Explain unknown names, suggest typos and identify unsupported commands |
| `otelCapture`                                                     | Obtain declarative telemetry environment or argument overlays          |

## Get started

```ts
import {
  allAgents,
  normalizeAgentId,
  agentSupportsCapability,
  codexAgent
} from "@poe-code/agent-defs-rust";

console.log(normalizeAgentId("CLAUDE:Provider/Model")); // claude-code:Provider/Model
console.log(agentSupportsCapability("pi-agent", "spawn")); // true
console.log(codexAgent.configPath); // ~/.codex/config.toml
const agentsWithMcp = allAgents.filter((agent) => agent.capabilities?.includes("mcp"));
```

## Usage notes

Use one coding-agent catalog for aliases, configuration paths, branding and
command capabilities. This private additive Rust rewrite provides the same Node
API as `@poe-code/agent-defs`, with zero npm runtime dependencies.

The standard-library Rust core also exposes `Registry`, UTF-16 `Specifier`
parsing/formatting and reusable `Registry::from_json` catalogs.
Each Rust definition can also carry optional `mcp_config` and `hook_config`
settings, including platform paths, formats, server shape, hook events, handler
types and placeholders, alongside its capabilities. Hook support derives from
this same definition file.
These settings stay separate from the existing Node agent metadata.
Telemetry argument templates escape endpoints as JSON and preserve Unicode, including lone
surrogates. This package does not load application configuration or read
environment variables.
