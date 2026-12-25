# sed

Apply a repeatable text edit wherever a workflow needs it. `sed` turns substitutions, line selection, and record rearrangement into a compact program, saving an agent from opening and rewriting each file by hand.

Use it in a pipeline to transform incoming text, or edit virtual files in place with optional backups when the result should replace the source.

```mermaid
flowchart LR
    Need["Text needing the same edit repeatedly"] --> Action["sed: apply a text transformation"]
    Action --> Result["Updated stream or edited files"]
```

| Task                 | Command                                  |
| -------------------- | ---------------------------------------- |
| Replace a word       | `sed 's/draft/final/g' notes.txt`        |
| Print selected lines | `sed -n '1,10p' notes.txt`               |
| Edit with a backup   | `sed -i.bak 's/draft/final/g' notes.txt` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { sedCommands } from "@poe-platform/safe-bash/commands/sed";

shell.use(sedCommands());
const result = await shell.exec("sed 's/draft/final/g' notes.txt");
console.log(result.stdout);
```

## Behavior and limits

`--help` lists the available options; `--version` identifies the Safe Bash implementation. `--debug` prints the parsed program and execution trace to standard output. `--sandbox` rejects script file reads, writes, and command execution before processing input; input files, `-f` script files, and `-i` edits remain available. `-b`/`--binary` preserve bytes, as the virtual filesystem already does by default.

Syntax and option errors return status `1`. Missing input files return `2` while processing continues with the remaining inputs. Fatal I/O failures, including unreadable script files and failed output writes, return `4`.

`--posix` restricts GNU script syntax and uses POSIX end-of-input behavior for `N`. Setting `POSIXLY_CORRECT` also selects that end-of-input behavior while retaining GNU script syntax.

GNU extensions include two-address ranges for file reads (`1,2r file`), one-record reads (`R`), first-record writes (`W`), version requirements through `v 4.9`, and multiline regex flags (`M`/`m`). The `e` command and substitution flag execute through the virtual shell and its existing capabilities and quotas. They require a host that supplies virtual command invocation. `q` and `Q` accept numeric exit statuses with GNU byte truncation (`q 256` returns `0`).

UTF-8 locales match characters; C/POSIX locales retain byte matching. Set finite quotas for large or untrusted programs and input.

In-place edits replace the named file and keep other hard links on the original content. Backup suffixes can use `*` for the input filename, including an existing destination directory: `sed -i'backups/*' 's/draft/final/g' notes.txt`. Directory symlinks and `..` are resolved within the virtual filesystem; `--follow-symlinks` also follows the final input symlink.

For regular-file backups, inode identity depends on the command implementation:

| Route | Backup inode | Writes through an existing input handle or hard link after the edit |
| --- | --- | --- |
| This TypeScript plugin, including its Safe Bash adapter | Original input inode, moved to the backup name (GNU-style retention) | Update the backup and original hard-link aliases; leave the edited file unchanged. |
| Native Rust `sed`, including `NativeOnly` and WASM `forceNative` | Independent snapshot with a new inode | Update only the original inode and its remaining aliases; leave both backup and edited file unchanged. |

Both routes publish a new inode for the edited path. Retained input handles keep reading the original inode; a retained handle to an overwritten backup keeps accessing that displaced backup inode. Native snapshot isolation is an intentional compatibility difference, so callers must not assume GNU inode or retained-handle parity across routes. A TypeScript bridge follows the TypeScript behavior only when it actually executes this plugin.

In-place editing requires a filesystem with atomic conditional publication, revision receipts, and permission metadata; unsupported backends refuse the edit without replacing the input. Both routes publish the backup and replacement together, retaining source and backup revision checks and directory ancestry guards. A rejected publication leaves both entries unchanged.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
