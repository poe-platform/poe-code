# @poe-code/config-mutations

Composable file and config mutation engine.

The runtime works without Node built-ins: paths default to portable POSIX semantics, atomic writes use Web Crypto IDs, and filesystem access is injected. Callers supply a native `FuseFileSystem`; reads and writes use bytes.

This package applies ordered filesystem, JSON, TOML, YAML, and template
mutations with dry-run support and observer hooks. Callers inject the filesystem
so tests can use `createMemoryFuseFileSystem()` and production flows can use
`await createRealFuseFileSystem("/")`. Injected cores remain caller-owned.

## Usage

```ts
import { configMutation, fileMutation, runMutations } from "@poe-code/config-mutations";

await runMutations(
  [
    fileMutation.ensureDirectory({ path: "~/.config/example" }),
    configMutation.merge({
      target: "~/.config/example/config.json",
      format: "json",
      value: { enabled: true }
    })
  ],
  { fs, homeDir: "/Users/me" }
);
```

## Public API

- `runMutations(mutations, context)`: applies mutations in order.
- `createConfigTransaction(fs)`: stages changes in a native overlay. Pass its `fs` to mutations, call `commit()` to apply them, and always call `destroy()` to retire the staging view. Failed commits attempt rollback through retained directory authority; the supplied filesystem stays caller-owned.
- `configMutation`: builders for config merge, prune, and transform mutations.
- `fileMutation`: builders for directory, file, backup, restore, and mode mutations.
- `templateMutation`: builders for template writes and template-backed config merges.
- `renderTemplate(template, variables)`: renders template variables.
- Filesystem helpers: `isNotFound`, `readFileIfExists`, `pathExists`, and `createTimestamp`.
- `await createMockFs(initialFiles?, homeDir?)` from `/testing` seeds native memory storage. Inspect it with native filesystem helpers and call `await fs.destroy()` when finished.

## Config Options

`MutationContext` controls execution:

| Option       | Type                | Description                                             |
| ------------ | ------------------- | ------------------------------------------------------- |
| `fs`         | `FuseFileSystem`    | Required native filesystem core.                            |
| `homeDir`    | `string`            | Required home directory for `~` expansion.              |
| `dryRun`     | `boolean`           | Reports changes without writing them.                   |
| `observers`  | `MutationObservers` | Receives mutation lifecycle events.                     |
| `templates`  | `TemplateLoader`    | Loads templates referenced by template mutations.       |
| `pathMapper` | `PathMapper`        | Redirects target directories for isolated config flows. |

Mutation builders also expose per-mutation options such as target path, format,
label, force removal, backup behavior, template id, and transform callbacks.

## Validation and safety

- Config merge mutations require object values; primitive merge payloads are rejected.
- Transform mutations do not rewrite a file when serialized output is unchanged.
- Directory creation, backup, and chmod mutations refuse targets that resolve through symlinked parents or symlinked files.
- Observer start events include the resolved target details that will be used by the mutation.

## Environment Variables

This package does not read or expose environment variables.
