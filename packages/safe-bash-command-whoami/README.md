# whoami

Print the effective user name visible to a virtual command. Give scripts a small, predictable identity query without inspecting host account state.

```mermaid
flowchart LR
    Input["Virtual user identity"] --> Command["whoami"]
    Command --> Output["Effective user name"]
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
