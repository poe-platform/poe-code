# yq

Make a repeatable configuration change without hand-editing each YAML file. `yq` selects and transforms structured values, so a script can update a setting, combine configuration layers, or extract fields while preserving supported YAML comments and styles.

Use JSON output for a consumer that needs it, or edit the source in place when the configuration itself is the deliverable.

Use `--help`, `eval --help`, or `eval-all --help` for the options supported by this
bounded profile. Upstream color output, CSV/TSV parsing controls, the interpolation
toggle, and Lua/properties customization flags are unavailable. XML supports
attribute/content/instruction names, namespace handling, and skipping processing
instructions. Declarations and processing instructions appear as `+p_*` keys;
separate text and CDATA segments remain ordered values under `+content`. Repeated
elements and instructions are grouped under their first key, as in upstream yq.
XML parsing remains strict UTF-8: DTDs, entity declarations, and recovery/directive
preferences are unavailable. External command execution is unavailable.

```mermaid
flowchart LR
    Need["Configuration and a required change"] --> Action["yq: select, merge, or update values"]
    Action --> Result["Updated configuration or extracted data"]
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

The default plugin uses Mike-yq semantics, which differ from jq in expression precedence and YAML typing. It supports aliases and comments. Assign `head_comment`, `line_comment`, or `foot_comment` to edit individual annotations; `... comments = ""` clears all comments, including mapping keys. Use `.field alias = "anchor-name"` to set an alias. Register one yq profile at a time; use explicit replacement to change an existing registration.

Common operations include `select`, `map`, `sort_keys`, `unique`, `group_by`, `has`, `length`, `to_json`, `from_json`, `from_yaml`, `to_string` (or `tostring`), and regex substitutions. `to_string` preserves YAML scalar spellings and converts maps and sequences to YAML strings. `eval-all` evaluates across files and documents. YAML aliases, tags, numeric spellings and merge-key precedence can affect results; use `explode(.)` when an operation should work on expanded alias values. XML input requires UTF-8. Explicit `-p` and `-o` formats include HCL (`h`) and KYAML (`ky`); KYAML input uses YAML syntax. HCL reads literal attributes, lists, objects, and labelled blocks. Lua input (`-p lua` or `-p l`) reads a returned literal table or scalar, including nested tables; it does not execute functions, loops, or host operations. These codecs retain the same document, node, depth, scalar, and output limits.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
