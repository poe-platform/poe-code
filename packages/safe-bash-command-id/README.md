# id

Give scripts a consistent answer when they ask which account and groups they are running as. `id` reads configured virtual account data, letting a workspace explain its identity without tying that answer to the host process's user.

Select numeric IDs or names for diagnostics and identity-dependent script behavior.

```mermaid
flowchart LR
    Input["A script asking about its account"] --> Action["Resolve virtual user and group information"]
    Action --> Result["IDs or names for the script to use"]
```

| Task              | Use      |
| ----------------- | -------- |
| Read the username | `id -un` |
| Read the user ID  | `id -u`  |
| Read group IDs    | `id -G`  |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { idCommands } from "@poe-platform/safe-bash/commands/id";

shell.use(idCommands());
const result = await shell.exec("id -un");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

The virtual `/etc/passwd` and `/etc/group` data can supply accounts; missing files use fallback accounts such as `sandbox`. Current-process IDs come from the plugin options or virtual environment; account files resolve their names without changing those IDs. Current numeric `-u`/`-g` output (including `-r`) and security context (`-Z`) do not access account files. Security context comes only from the plugin’s `context` option or the virtual `SELINUX_CONTEXT` environment variable, in that order. When available, it appears as `context=...` in default current-process output unless `POSIXLY_CORRECT` is set (even to an empty value). User operands and selected ID modes omit it. Without either configured source, default output omits the context and `-Z` exits with status 1 and `id: can't get process context`; no host security state is queried. Explicit `-Z` remains available with `POSIXLY_CORRECT`. `-Z` accepts and ignores `-n` and `-r`, including their long forms; `-z` selects a NUL terminator. It cannot be combined with another primary output mode or a user operand. Numeric `-u`/`-g` output for a user operand reads only `/etc/passwd`, without loading group memberships. A named or numeric user operand uses that account’s UID and primary GID for both real and effective output. Exact usernames take precedence over numeric UIDs; prefix a UID with `+` to skip username lookup (for example, `id -un +1000`). `-u`, `-g`, and `-G` select IDs, with `-n` selecting names. An unresolved group name stays numeric: default output omits its parenthesized name, while `-gn` and `-Gn` also report the missing name and exit with status 1. `-G` lists the real primary group, the effective primary group if different, then remaining groups without duplicates. Explicitly configured process groups keep their membership when virtual account files supply names. `-z` emits NUL delimiters for supported output modes. Long options accept unique abbreviations such as `--us`; ambiguous prefixes such as `--g` fail. Options may follow user operands unless `POSIXLY_CORRECT` is set, which stops option parsing at the first operand. `--` always ends option parsing. Help and version output identify the Safe Bash sandbox runtime. The owning execution budget is checked while parsing accounts, resolving users and memberships, and formatting output; an exhausted budget propagates its original reason. Memberships are indexed once and expanded only for requested group output. Account indexes and one output record at a time are admitted to the owning memory budget; reservations are released on success, failure, and cancellation. A refused output write stops before resolving later operands. `maxPasswdBytes` bounds both account files; this is virtual identity information, not proof of host privileges.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
