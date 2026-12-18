# chmod

Prepare virtual files with the permissions their next consumer expects. Mark a generated script executable, apply an exact configuration-file mode, or copy the permissions of a template without rewriting its contents.

Symbolic changes are useful when just one permission should change; octal modes make the intended final permissions explicit.

```mermaid
flowchart LR
    Input["A generated file and required access mode"] --> Action["Apply symbolic, octal, or reference permissions"]
    Action --> Result["A file with the intended permission metadata"]
```

| Task                      | Use                                   |
| ------------------------- | ------------------------------------- |
| Set an exact mode         | `chmod 640 /config`                   |
| Add executable permission | `chmod u+x /script.sh`                |
| Copy another file's mode  | `chmod --reference=/template /config` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { chmodCommands } from "@poe-platform/safe-bash/commands/chmod";

shell.use(chmodCommands());
const result = await shell.exec("chmod 640 /config");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Octal and symbolic modes operate on the supplied filesystem's permission capabilities. Operator-prefixed octal clauses can be combined with symbolic clauses in order, such as `chmod '=600,u+x' /script.sh`; numeric clauses ignore the umask. `-c` reports only effective permission changes; `-v` also reports retained permissions, failed changes, inaccessible files, and skipped symbolic links. The last `-v` or `-c` option wins, so `-vc` reports changes only. Filenames use shell-escaped quoting; `-f` suppresses errors on stderr without hiding verbose records on stdout. Successful changes use the permissions returned by the filesystem, including when it clears requested special bits. Leading-minus modes such as `-r` remove permissions. If the umask leaves permissions that would otherwise be removed, the command applies the change, warns, and exits with status 1. Put `--` before the mode to accept the umask-filtered result without that warning, or use `a-w` to remove write permissions regardless of the umask. Recursive changes protect the virtual root by default; `--no-preserve-root` explicitly changes that policy. Metadata traversal and output quotas remain available through command options.

With `-R`, `-H` follows command-line directory links (the default), `-L` follows directory links throughout the tree, and `-P` never traverses links. The last traversal option wins. `-h`/`--no-dereference` changes the link itself when the filesystem supports it; `--dereference` changes its target. These choices are independent of directory traversal, and `-R -P --dereference` is rejected. Reference files are always dereferenced. Long options accept unambiguous prefixes, such as `--preserve-ro` and `--ref`; `chmod --ref -r /file` copies permissions from the file named `-r`. Directory cycles fail without unbounded traversal.

Options normally work before or after the mode and filenames. When `POSIXLY_CORRECT` is set (even to an empty string), option parsing stops at the first operand: `chmod 644 file -v` changes both `file` and the file named `-v` quietly. Put options before the mode in that environment. `--` ends option parsing explicitly.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
