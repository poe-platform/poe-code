# zdiff

Review line differences between compressed or plain files. Decode gzip inputs as needed and produce a text diff without a separate extraction step.

```mermaid
flowchart LR
    Input["Gzip or plain text files"] --> Command["zdiff"]
    Command --> Output["Text differences"]
```

| Task                   | Command                  |
| ---------------------- | ------------------------ |
| Compare text files     | `zdiff old.gz new.gz`    |
| Request a unified diff | `zdiff -u old.gz new.gz` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { zdiffCommands } from "@poe-platform/safe-bash/commands/zdiff";

shell.use(zdiffCommands());
const result = await shell.exec("zdiff old.gz new.gz");
console.log(result.stdout);
```

## Behavior and limits

Underlying diff options are accepted. `maxDecodedBytes` bounds cumulative decoded bytes and sources remain unchanged.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
