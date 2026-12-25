# Config Mutations Rust

Update structured settings from a native integration without replacing the user's whole file. This private Rust package parses supported formats, applies requested mutations through SafeFS, and keeps injected filesystem ownership with the caller.

Use it for an installer or setup command that needs to merge one nested value, render a file, or coordinate supported edits. Format parsing supplies the structure that text substitutions would have to infer.

```mermaid
flowchart LR
    Need["A setting or file the<br/>integration must change"] --> Work["Parse and apply the requested mutations"]
    Work --> Result["Updated configuration with<br/>unrelated values retained"]
```

## Get started

```ts
import { jsonFormat, modifyAtPath } from "@poe-code/config-mutations-rust/json";

const config = jsonFormat.parse('{ // preserved\n "enabled":true,\n}');
const updated = modifyAtPath('{ // preserved\n "enabled":true,\n}', ["enabled"], false);

import { tomlFormat } from "@poe-code/config-mutations-rust/toml";
const servers = tomlFormat.parse('[mcp_servers.agent]\ncommand = "node"\n');
const toml = tomlFormat.serialize(servers);

import { yamlFormat } from "@poe-code/config-mutations-rust/yaml";
const settings = yamlFormat.parse("extensions:\n  terminal:\n    enabled: true\n");
const yaml = yamlFormat.serialize(settings);

import {
  runMutations,
  fileMutation,
  configMutation,
  templateMutation
} from "@poe-code/config-mutations-rust";
const result = await runMutations(
  [
    fileMutation.ensureDirectory({ path: "~/.agent" }),
    { kind: "chmod", target: "~/.agent", mode: 0o700 },
    { kind: "removeFile", target: "~/.agent/empty", whenEmpty: true }
  ],
  { fs: yourFileSystem, homeDir: yourHomeDirectory, dryRun: true }
);

// Preserve the first baseline, including an originally missing file.
await runMutations([fileMutation.backup({ target: "~/.agent/config.json", once: true })], {
  fs: yourFileSystem,
  homeDir: yourHomeDirectory
});
// Later, restore and consume the most recent generated backup.
await runMutations([fileMutation.restoreBackup({ target: "~/.agent/config.json" })], {
  fs: yourFileSystem,
  homeDir: yourHomeDirectory
});

// Merge JSONC, TOML or YAML, preserving a backup when the input is invalid.
await runMutations(
  [
    configMutation.merge({ target: "~/.agent/config.json", value: { enabled: true } }),
    configMutation.prune({ target: "~/.agent/config.json", shape: { legacy: {} } }),
    configMutation.transform({
      target: "~/.agent/config.json",
      transform: (doc) => ({ content: { ...doc, version: 2 }, changed: true })
    })
  ],
  { fs: yourFileSystem, homeDir: yourHomeDirectory }
);

await runMutations(
  [
    templateMutation.write({
      target: "~/.agent/prompt.md",
      templateId: "prompt",
      context: { name: "agent" }
    })
  ],
  { fs: yourFileSystem, homeDir: yourHomeDirectory, templates: async (id) => yourTemplates[id] }
);
```

```ts
import { createMockFs, parseJson } from "@poe-code/config-mutations-rust/testing";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
const fs = await createMockFs({ "~/agent.json": '{"enabled":false}\n' });
await runMutations([configMutation.merge({ target: "~/agent.json", value: { enabled: true } })], {
  fs,
  homeDir: "/home/test"
});
const enabled = parseJson(
  new TextDecoder().decode(await readFuseFile(fs, "/home/test/agent.json"))
).enabled;
await fs.destroy();
```

## Usage notes

Read and update JSONC, TOML or YAML configuration through native FUSE storage.
This private Rust implementation shares the public `@poe-platform/safe-fs` runtime and `FuseFileSystem` contract with the TypeScript configuration package. Injected cores remain caller-owned.

The own Rust parser and editor preserve UTF-16 strings, trailing commas, indentation,
line endings and unaffected comments. Node supplies serialization and property
operations that retain Date, getter, array-hole and patch-reference behavior.
The Rust codec is independent of Node and uses only std and own path crates.

YAML supports block and flow collections, multiline strings, YAML 1.1 scalar
resolution, merge keys, binary and temporal tags, and safe own properties.
Configuration parsing accepts repeated identical `%YAML 1.1` or `%YAML 1.2`
directives, matching yaml 2.9.0 and retaining the selected scalar schema.
Conflicting or repeated unsupported versions still reject, as do multiple documents;
single unknown directives retain their existing admission. Go YAML scanning remains strict.
Serialization preserves shared references and circular objects as YAML anchors;
host getters, `toJSON`, Maps and iterators retain JavaScript behavior. Unsupported
scalar errors preserve constructor names and occur after source hooks finish. Parsed Date
and Symbol aliases retain scalar identity. YAML configuration nesting is bounded
to 512 levels, with alias expansion checks before cloning; cyclic input rejects
promptly instead of overflowing the original configuration clone.

The `./execution` API runs directory creation/removal, guarded file removal,
permission changes, backups, restoration and configuration updates in order.
The `fileMutation` and `configMutation` factories
keeps resolver and guard identities while deriving its layouts from Rust. Its Rust state machine checks symbolic links before
writes, retains dry-run outcomes and requests host controls lazily; injected
filesystem errors and observers retain their identities. Paths must start with
`~` and remain inside the managed home before optional mapping.

The std-only `snapshot` module decodes binary tree/graph snapshots and preserves
UTF-16 source units and opaque host tokens. Node bindings and other Rust callers
share this implementation; truncated, trailing and excessively deep inputs reject.

The Rust core also includes `atomic::AtomicMachine` for exclusive temporary
writes, ten collision retries, rename and cleanup. It executes through injected
platform requests and preserves host error tokens. Terminal states release owned
buffers immediately. This is an internal foundation
for the remaining handlers; it is not a new public npm API.

It is not integrated into applications. JSON nesting is bounded to 512
levels; malformed edit input
is rejected rather than recovered by the development oracle's tolerant editor.
The standalone JSON codec retains `__proto__` keys as ordinary own data properties.
Public mutation and testing APIs instead match the original JSONC assignment-and-clone
behavior, including duplicate keys after null-prototype assignments. Rust computes
the resulting own fields without assigning JavaScript object prototypes.
Removing the final array item also fixes an SDK bug that joins adjacent numbers
(`remove [1,2,3] at index 2` returns `[1,2]`, instead of `[1,23]`).
TOML parsing and diagnostics retain recorded smol-toml 1.7.1 compatibility expectations;
the SDK is not a runtime dependency. TOML nesting is bounded to 1,000 levels, including dotted paths combined with
literal nesting. Array-of-table headers preserve the reference parser's cursor
behavior, including its acceptance of `[[section]` at end of input. Rust does not guarantee a
speedup for every workload: native transfer overhead can outweigh parsing savings
on small documents, and JavaScript TOML serialization currently remains faster.

Local YAML measurements on Node 22/macOS ARM64 showed faster native parsing and
serialization for small, 64-property and 4,096-property workloads. The largest
parse took 5.3 ms versus 233 ms; serialization took 4.2 ms versus 10.5 ms.
This is workload-specific evidence, not a guarantee on other platforms. Peak RSS
was about 156 MB for either implementation; no memory reduction is claimed.

A 64-field JSON merge/prune/transform round trip on the same platform takes
about 223 µs native versus 180 µs in TypeScript. A controlled-host check of 5,120
round trips retains about 104/106 MB RSS and 9.1/9.5 MB JS heap respectively;
both implementations are loaded in each process. This finite check does not
establish a general memory advantage or leak-free guarantee.
