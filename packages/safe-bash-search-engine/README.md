# Search virtual files

Help an agent locate relevant text in the workspace it already has. Search commands use this library's shared options and matching helpers to operate on the filesystem supplied to Safe Bash, avoiding a copy to host files just to run a search utility.

Use the shared engine when implementing related search behavior so file selection and matching options stay aligned across commands.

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

For `rg`, `\d`, `\s`, and `\w` use Unicode character properties. Rust bracket unions, intersections (`&&`), differences (`--`), and symmetric differences (`~~`) compose with scoped `i`, `m`, `s`, `R`, `U`, `u`, and `x` flags. Disabling `u` selects byte matching and ASCII classes. Nested classes and set operations share a limit of 256 per pattern.

See [regex matching](../safe-bash-regex-engine/README.md) for pattern behavior.
