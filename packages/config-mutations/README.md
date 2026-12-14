# Config Mutations

Add your application's settings to existing files without making users choose between your setup and theirs. Config Mutations parses JSON, TOML, and YAML, applies ordered edits, and supports templates and grouped transactions through an injected filesystem.

Use it for configure and unconfigure commands that should change selected values while preserving unrelated configuration. Callers share mutation and observation behavior instead of maintaining separate editors for each format.

```mermaid
flowchart LR
    Need["Setup requests a few configuration changes"] --> Work["Parse files and apply ordered edits"]
    Work --> Result["Configured application with<br/>existing settings retained"]
```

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

## API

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
| `fs`         | `FuseFileSystem`    | Required native filesystem core.                        |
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
