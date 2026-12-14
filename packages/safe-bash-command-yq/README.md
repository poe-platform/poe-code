# yq

Read and edit structured documents with the Mike-yq expression profile. Select values, transform collections, merge documents, and update YAML while retaining comments and styles where supported.

```mermaid
flowchart LR
    Input["Structured document and expression"] --> Command["yq"]
    Command --> Output["Selected values or edited document"]
```

| Task                    | Command                                                           |
| ----------------------- | ----------------------------------------------------------------- |
| Read a value            | `yq '.name' config.yml`                                           |
| Update a value in place | `yq -i '.enabled = true' config.yml`                              |
| Output JSON             | `yq -o=json '.' config.yml`                                       |
| Merge two files         | `yq ea 'select(fi == 0) * select(fi == 1)' base.yml override.yml` |

## Use in Safe Bash

This profile requires the optional `yaml@2.9.0` peer dependency to be available to the host.

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { yqCommands } from "@poe-platform/safe-bash/commands/yq";

shell.use(yqCommands());
const result = await shell.exec("yq '.name' config.yml");
console.log(result.stdout);
```

## Behavior and limits

The default plugin uses Mike-yq semantics, which differ from jq in expression precedence and YAML typing. It supports aliases and comments. Register one yq profile at a time; use explicit replacement to change an existing registration.

Common operations include `select`, `map`, `sort_keys`, `unique`, `group_by`, `has`, `length`, `to_json`, `from_json`, `from_yaml`, and regex substitutions. `eval-all` evaluates across files and documents. YAML aliases, tags, numeric spellings and merge-key precedence can affect results; use `explode(.)` when an operation should work on expanded alias values. XML input requires UTF-8.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
