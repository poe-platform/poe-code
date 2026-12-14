# Search virtual files

Run text searches over the filesystem supplied to Safe Bash. This workspace holds shared search options and matching helpers used by search commands, so applications can search agent workspaces without calling a host utility.

```mermaid
flowchart LR
    A["Pattern and virtual files"]
    B["Search and matching rules"]
    C["Matching lines or paths"]
    A --> B --> C
```

| Task                      | Command                   |
| ------------------------- | ------------------------- |
| Search text by pattern    | `grep`                    |
| Search a directory tree   | `rg`                      |
| Use familiar grep aliases | `egrep`, `fgrep`, `rgrep` |

## Use it

With the relevant plugins registered:

```sh
grep -n TODO notes.txt
rg -n TODO /work
```

Use the [grep](../safe-bash-command-grep/README.md) and [rg](../safe-bash-command-rg/README.md) command exports. The engine root has no direct application API; internal helpers live in its subpaths.

## Behavior and limits

Matching profiles and resource limits belong to the selected command. Shared matching does not imply every native grep or ripgrep flag is implemented.

See [regex matching](../safe-bash-regex-engine/README.md) for pattern behavior.
