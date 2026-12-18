# cp

Prepare a working copy before editing a file or assembling a set of deliverables. `cp` copies files and directory trees within the supplied filesystem, so a workflow can keep its inputs and outputs in the same virtual workspace.

Select the metadata and directory layout you need to preserve, and choose how existing destinations should be handled.

```mermaid
flowchart LR
    Input["Source files or a template directory"] --> Action["Copy the selected layout and metadata"]
    Action --> Result["A working copy or assembled deliverable"]
```

| Task                       | Use                              |
| -------------------------- | -------------------------------- |
| Copy a file                | `cp /source /copy`               |
| Back up a file in place    | `cp -fb /file /file`             |
| Copy a directory tree      | `cp -R /source-dir /copy-dir`    |
| Keep existing destinations | `cp --update=none /source /copy` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { cpCommands } from "@poe-platform/safe-bash/commands/cp";

shell.use(cpCommands());
const result = await shell.exec("cp /source /copy");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Interactive overwrites (`-i`) accept responses starting with `y` or `Y` in the C/POSIX profile, including C UTF-8. The supported `en_US.UTF-8` and `en_US.utf8` profiles also accept `+` and `1`. The first nonempty value of `LC_ALL`, `LC_MESSAGES`, then `LANG` selects the profile; other names use C/POSIX. Each reply is drained through newline or EOF while retaining only its first byte, so long replies do not accumulate a line buffer. Prompts and diagnostics remain in English. Declined overwrites and invalid arguments return status 1; invalid arguments include a `cp --help` hint.

`--force --backup` allows copying a regular file onto its own name; `--backup=numbered` keeps sequential backups. The source is streamed in bounded blocks and remains intact if reading, cancellation, input-budget checks, or backup publication fail. Distinct hard-link names still receive the same-file error.

New entries respect the shell umask. `-p` or `--preserve=mode` retains source permissions. Copies continue with other sources and directory entries after an entry fails, including permission, read-only filesystem, or unsupported-capability errors, and return status 1 if any entry failed. `--parents` retains source directories beneath an existing destination, preserving newly created ancestors with `-p` or `-a` while leaving existing ancestor metadata alone.

Source reads and destination publication require the filesystem's supported capabilities. `-a` and `--preserve=all` preserve mode, matching ownership, timestamps (including symbolic links), and hard-link relationships. The sandbox has no ACL or security-context/extended-attribute write capability; these are omitted by archive/all, and explicit `--preserve=context` or `--preserve=xattr` requests fail before copying. Ownership changes remain unsupported; differing owners fail explicitly. `maxDirectoryEntries` and `maxRecursiveDirectoryDepth` default to `Infinity`. Directory listings and sort storage, timestamp snapshots, and retained hard-link identities use the shared working-memory budget; exhaustion stops copying, and reservations are released when their state retires. Listings stay charged throughout recursive traversal, including suspended copies, and retire on errors and cancellation.

`--reflink=auto|never` and `--sparse=auto|never` use bounded ordinary copying. SafeFS does not expose reflink cloning or sparse extent creation: `--reflink` (equivalent to `--reflink=always`) and `--sparse=always` fail before changing destinations that require content copying. Recursive copies cannot recreate device nodes, FIFOs, or sockets; `--copy-contents` explicitly selects content reads where the supplied filesystem supports them, under the usual size, cancellation, and input-budget checks.

`--strip-trailing-slashes` removes trailing slashes from source operands only. `--update=none-fail` leaves existing destinations unchanged, diagnoses each skipped file, and returns status 1 while continuing other copies. `--debug` includes verbose paths and reports unavailable offload, reflink, and sparse-detection methods for content copies.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
