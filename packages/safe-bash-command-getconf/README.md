# getconf

Let a ported shell script query the limits its virtual environment advertises instead of hard-coding assumptions. `getconf` exposes system and path values such as argument and name limits, giving the script a consistent place to ask for configuration.

The values describe the virtual profile, which is useful when host machine settings should not determine the script's configuration view.

```mermaid
flowchart LR
    Input["A script needing a system or path setting"] --> Action["Query the configured virtual profile"]
    Action --> Result["A value for the script to use"]
```

| Task                 | Use                  |
| -------------------- | -------------------- |
| List values          | `getconf -a`         |
| Query a path limit   | `getconf NAME_MAX /` |
| Query a system value | `getconf ARG_MAX`    |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { getconfCommands } from "@poe-platform/safe-bash/commands/getconf";

shell.use(getconfCommands());
const result = await shell.exec("getconf -a");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

System variables include `PAGESIZE`, `LONG_BIT`, `ARG_MAX`, the fixed byte limits `SCHAR_MAX=127`, `SCHAR_MIN=-128`, `UCHAR_MAX=255`, and processor-count values; path variables include `NAME_MAX`, `PATH_MAX`, and `PIPE_BUF`. `CHOWN_RESTRICTED`, `NO_TRUNC`, and `VDISABLE` alias their `_POSIX_` path features, require a pathname, and use the same configured values. Values describe the virtual profile, not a live host probe. `LOGNAME_MAX` aliases `LOGIN_NAME_MAX`, including its configured value (256 by default). System variables reject a pathname. Supplied pathnames are resolved in the virtual filesystem, following symlinks before `..` and requiring a directory for a trailing slash. Empty or missing paths fail; filesystem errors and cancellation retain their cause. Omitted argument and output quotas are unbounded. An explicit `maxArgumentBytes` counts UTF-8 bytes across arguments and rejects at the first excess byte without allocating encoded copies.

POSIX portability bounds are available under their `_POSIX_` and `_POSIX2_` names. For example, `_POSIX_RE_DUP_MAX` and `_POSIX2_RE_DUP_MAX` are `255`, independently of the operating `RE_DUP_MAX` value (`32767` by default). The compatibility names `POSIX2_BC_BASE_MAX`, `POSIX2_BC_DIM_MAX`, `POSIX2_BC_SCALE_MAX`, `POSIX2_BC_STRING_MAX`, `POSIX2_EXPR_NEST_MAX`, and `POSIX2_LINE_MAX` alias the corresponding `_POSIX2_` bounds. These system constants reject a pathname.

Query LP64 support with `_POSIX_V7_LP64_OFF64`, `_POSIX_V6_LP64_OFF64`, or `_XBS5_LP64_OFF64`. These names return the same configured values as their existing unprefixed spellings (default `1`). GNU aliases `V6_LP64_OFF64` and `V7_LP64_OFF64` use those same values. `VERSION` aliases `_POSIX_VERSION` (`200809` by default), including configured overrides.

Select the virtual LP64 environment with `-v POSIX_V7_LP64_OFF64` or `-vPOSIX_V7_LP64_OFF64`. The corresponding `POSIX_V6_LP64_OFF64` and `XBS5_LP64_OFF64` specifications use the same profile. Unknown specifications and unsupported data models fail with status 2; the command never launches a host executable to select another environment.

`getconf -a` uses GNU’s 35-column name field. Its table and one output row at a time share the invocation’s memory budget; configured strings are borrowed, and reservations are released on completion, writer failure, or cancellation. Unknown variables fail with status 2; filesystem failures fail with status 3 and a `pathconf:` diagnostic. The sandbox validates an explicit `-a` pathname before listing values. Diagnostics use C/English messages; locale environment variables do not load host translation catalogs.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
