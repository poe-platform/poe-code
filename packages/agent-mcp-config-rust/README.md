# Agent MCP Config Rust

Connect supported coding agents to the same MCP service from a native configuration tool. The Rust bindings translate one server definition into the selected agent's settings while preserving unrelated configuration.

This private implementation is useful for installers that need to add or remove their own server entry without taking over the whole file. Conflicts are reported, and removal can require the stored configuration to match.

```mermaid
flowchart LR
    Need["One MCP service to install"] --> Work["Select native agent settings<br/>and merge the entry"]
    Work --> Result["Agent can discover the configured service"]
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
