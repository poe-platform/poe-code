# yes

Supply a repeated response or text pattern without writing a loop. `yes` feeds lines until the consumer stops, which is useful for commands expecting repeated input or for generating a bounded sample through a downstream limiter.

Use the default affirmative line or choose a custom string; let the consuming step determine how much it needs.

```mermaid
flowchart LR
    Need["Consumer waiting for repeated lines"] --> Action["yes: emit the chosen text"]
    Action --> Result["Input until the consumer has enough"]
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
