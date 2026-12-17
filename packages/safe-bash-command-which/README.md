# which

Check which executable path a script can find before relying on its name. `which` searches the virtual environment’s PATH and filesystem, helping diagnose a missing command file or an unexpected lookup result.

Use the resolved path in a diagnostic report or when the next operation needs an explicit executable location.

```mermaid
flowchart LR
    Need["Command name with an uncertain location"] --> Action["which: search the virtual PATH"]
    Action --> Result["Executable path or a missing-file result"]
```

| Task                     | Command           |
| ------------------------ | ----------------- |
| Find a command           | `which demo`      |
| Inspect an explicit path | `which /bin/demo` |
| List every match         | `which --all demo` |
| Include shell aliases    | `alias \| which --read-alias demo` |
| Include shell functions  | `declare -f \| which --read-functions demo` |
| Omit relative PATH entries | `which --skip-dot demo` |
| Abbreviate home paths    | `which --show-tilde demo` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { whichCommands } from "@poe-platform/safe-bash/commands/which";

shell.use(whichCommands());
const result = await shell.exec("which demo");
console.log(result.stdout);
```

## Behavior and limits

Lookup uses the virtual environment and filesystem. A file must satisfy the command’s executable lookup rules; this does not inspect the host PATH.

GNU which 2.21 options are supported alongside BSD `-a` and silent `-s`: `--all`, `-i`/`--read-alias`, `--read-functions`, `--skip-alias`, `--skip-functions`, `--skip-dot`, `--skip-tilde`, `--show-dot`, `--show-tilde`, `--tty-only`, `--help`, and `-v`/`-V`/`--version`. Put options before command names; `--` ends option parsing. Existing BSD path spelling and status remain: missing commands return 1 without a diagnostic.

Alias and function definitions come only from stdin and are never executed. Matching aliases show their definitions and indented command locations; matching functions show their definitions before PATH matches. `--all` includes further matches. Skip controls override the corresponding read control regardless of order and avoid reading stdin when both readers are disabled.

Dot and tilde controls use the virtual cwd and `HOME`. Only `~/` expands; other users’ home directories are never read from the host. `--skip-dot` excludes relative paths; `--skip-tilde` also excludes absolute paths under `HOME`. `--show-dot` abbreviates dot-prefixed matches within cwd. `--show-tilde` abbreviates home paths unless virtual `EUID` (or `UID`) is zero. `--tty-only` suppresses subsequent dot/tilde options when stdout is not a virtual terminal; other options still apply.

Optional `limits.maxInputBytes` bounds alias/function input before decoding. Existing argument, PATH, probe and output limits also cover these lookups. Limits default to unlimited; host input, memory, execution budgets and cancellation remain enforced.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
