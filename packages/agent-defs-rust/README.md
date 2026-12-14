# Agent Definitions Rust

Resolve coding-agent names and aliases through one shared catalog. Discover supported commands, configuration paths, binary names, and branding without duplicating provider tables in your application. This private Rust implementation exposes native bindings; its supported surface and host requirements are described below.

```mermaid
flowchart LR
    Input["Agent name or alias"] --> Work["Agent catalog in Rust"]
    Work --> Output["Definition and capabilities"]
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
