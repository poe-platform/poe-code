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

Identity comes from the virtual user configuration and `/etc/passwd`, with `USER`, `LOGNAME`, or `sandbox` fallbacks. `maxPasswdBytes` bounds password-file reads; missing files use fallback names.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
