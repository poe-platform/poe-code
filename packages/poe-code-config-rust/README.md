# Poe Code Config Rust

Give native-backed commands one answer to which setting wins. This private Rust implementation resolves declared scopes across defaults, global and project files, and environment overrides, with shared validation and schema generation.

Use it when several commands read or write the same settings. Typed scopes keep their names and rules together, and the configuration store handles persistence instead of each caller reproducing precedence and file-update logic.

```mermaid
flowchart LR
    Need["Defaults, project settings,<br/>and environment overrides"] --> Work["Resolve and validate the declared scope"]
    Work --> Result["Commands use consistent effective settings"]
```

Filesystem operations share the application's public `@poe-platform/safe-fs`
peer runtime, handles, errors, and types. Supplied filesystems remain caller-owned.

## What you can do

- Define typed scopes and resolve file values, environment overrides and defaults.
- Read global/project configuration with extension chains and read-only access.
- Write scopes atomically and recover invalid documents with exclusive backups.
- Merge runtime settings recursively while preserving other nested value identities.
- Inspect environment overrides, initialize project configuration and select edit targets.
- Parse host/container runtime settings, memory options and provider base URLs.
- Compose pipeline, experiment and loop callbacks.
- Track template images and runtime jobs with serialized atomic mutations.
- Save configured services, migrate legacy credentials and remove global/project layers with rollback.
- Compile static typed scopes into JSON Schema from source maps or file entry points.

## Get started

```ts
import { createConfigStore, defineScope } from "@poe-code/poe-code-config-rust";
import { openRealFuseFileSystem } from "@poe-platform/safe-fs/fs/real";

const scope = defineScope("agent", {
  timeout: { type: "number", default: 30, env: "AGENT_TIMEOUT", doc: "Timeout" }
});
const fs = await openRealFuseFileSystem("/");
try {
  const settings = createConfigStore({ fs, filePath: "/home/user/.poe-code/config.json" });
  await settings.scope(scope).set("timeout", 60);
  console.log(await settings.scope(scope).getAll());
} finally {
  await fs.destroy();
}
```
