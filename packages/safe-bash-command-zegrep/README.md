# zegrep

Look for several related patterns across archived logs in one search. `zegrep` applies extended regular expressions to gzip or plain input, so an investigation can match alternatives without first creating decompressed files.

Use it when the event you need has several spellings or a pattern more expressive than a literal message.

```mermaid
flowchart LR
    Need["Archived logs and related search patterns"] --> Action["zegrep: decode and match extended expressions"]
    Action --> Result["Relevant events for investigation"]
```

| Task                | Command                              |
| ------------------- | ------------------------------------ |
| Find either pattern | `zegrep 'error\|warning' app.log.gz` |
| Show line numbers   | `zegrep -n error app.log.gz`         |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { zegrepCommands } from "@poe-platform/safe-bash/commands/zegrep";

shell.use(zegrepCommands());
const result = await shell.exec("zegrep 'error|warning' app.log.gz");
console.log(result.stdout);
```

## Behavior and limits

Uses extended-regex grep behavior with a cumulative `maxDecodedBytes` limit. Matching binary input returns success and a binary-match message on stderr; `-I` skips binary input, and `-a` searches it as text. Traversal and NUL-delimiter limitations follow the zgrep profile.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
