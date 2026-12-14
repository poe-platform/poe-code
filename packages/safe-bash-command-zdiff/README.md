# zdiff

Review what changed in an archived text file without unpacking both versions first. `zdiff` decodes gzip inputs as needed and produces line differences, making archived configuration or log comparisons a single step.

Mix compressed and plain inputs when one version has already been extracted.

```mermaid
flowchart LR
    Need["Two archived or plain text versions"] --> Action["zdiff: decode and compare lines"]
    Action --> Result["Changes ready for review"]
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
