# yes

Feed repeated lines to a virtual pipeline until its consumer stops. Use the default affirmative response or supply a custom space-joined string.

```mermaid
flowchart LR
    Input["Repeated value"] --> Command["yes"]
    Command --> Output["Continuous line stream"]
```

| Task                        | Command     |
| --------------------------- | ----------- |
| Repeat the default response | `yes`       |
| Repeat a custom word        | `yes ready` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { yesCommands } from "@poe-platform/safe-bash/commands/yes";

shell.use(yesCommands());
const result = await shell.exec("yes ready | head -n 3");
console.log(result.stdout);
```

The example requires `head` to be registered. It collects three lines, then closes the producer’s output.

## Behavior and limits

The stream is intentionally unbounded until downstream closes, cancellation arrives, or a configured byte budget is reached. Use it with a consuming pipeline or finite limit instead of collecting unlimited output.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
