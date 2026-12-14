# Agent MCP Config Rust

Connect local coding agents to MCP servers using one normalized configuration. Write each agent's native file format while preserving unrelated settings. This private Rust implementation exposes native bindings; its supported surface and host requirements are described below.

```mermaid
flowchart LR
    Input["MCP server definition"] --> Work["Agent configuration writer in Rust"]
    Work --> Output["Native MCP settings"]
```

Filesystem operations share the application's public `@poe-platform/safe-fs`
peer runtime, handles, errors, and types. Supplied filesystems remain caller-owned.

## What you can do

| API                   | Use                                                                              |
| --------------------- | -------------------------------------------------------------------------------- |
| `resolveAgentSupport` | Resolve aliases and distinguish unsupported agents from unknown names            |
| `configure`           | Add a server, preserve unrelated settings, and reject conflicting configurations |
| `unconfigure`         | Remove a server by name or only when its configuration matches                   |

## Get started

```ts
import {
  configure,
  unconfigure,
  type ApplyOptions,
  type McpServerEntry
} from "@poe-code/agent-mcp-config-rust";
import fs from "node:fs/promises";
import os from "node:os";

const options: ApplyOptions = {
  fs,
  homeDir: os.homedir(),
  platform: process.platform as ApplyOptions["platform"]
};
const server: McpServerEntry = {
  name: "tools",
  config: { transport: "stdio", command: "node", args: ["tools.js"] }
};

await configure("claude", server, options);
await unconfigure("claude", "tools", options);
```

## Usage notes

This is a private, additive implementation: existing integrations still use
their original packages. It ships one native addon and uses SafeFS for filesystem
operations. The Rust core uses the standard library and own path crates;
napi-rs powers the Node binding. Node built-ins handle filesystem operations,
URL parsing and JavaScript object behavior. Foreign server values retain their
references, getter order and thrown errors.
