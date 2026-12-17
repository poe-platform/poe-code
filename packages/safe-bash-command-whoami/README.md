# whoami

Let a script report the user identity exposed by its virtual session. `whoami` provides a single name for diagnostic messages and environment checks, without requiring the script to inspect account records itself.

The result reflects the virtual command’s effective user context, not an ambient host-account lookup.

```mermaid
flowchart LR
    Need["Script needs its session identity"] --> Action["whoami: read the effective virtual user"]
    Action --> Result["A name for diagnostics or checks"]
```

| Task                  | Command  |
| --------------------- | -------- |
| Read the current user | `whoami` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { whoamiCommands } from "@poe-platform/safe-bash/commands/whoami";

shell.use(whoamiCommands());
const result = await shell.exec("whoami");
console.log(result.stdout);
```

## Behavior and limits

An effective UID from configuration or `EUID`/`UID` resolves through virtual `/etc/passwd`, with built-in names for root (0), daemon (1), and nobody (65534). An unresolved effective UID writes a diagnostic to stderr and exits with status 1, even when environment names are set. Without an effective UID, identity falls back to configured `user`, `WHOAMI`, `USER`, `LOGNAME`, then `sandbox`. Passwd records must have seven colon-separated fields, a nonempty name, and a nonempty decimal UID; malformed records are skipped. Names read from passwd retain their original bytes. `maxPasswdBytes` bounds password-file reads.

Help and diagnostics use English; `LANGUAGE` and message locales do not load host translation catalogs. Help omits the translation-report hint for English message locales (`LC_ALL`, then `LC_MESSAGES`, then `LANG`). Extra-operand quoting follows `LC_ALL`, then `LC_CTYPE`, then `LANG`: UTF-8 retains printable Unicode and uses curly quotes; C/POSIX and unsupported encodings escape non-ASCII bytes. Invalid UTF-8 bytes remain escaped. The version banner reproduces the GNU coreutils 9.7 compatibility target.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
