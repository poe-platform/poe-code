# Safe Bash commands

Build a shell from the tools your application needs. Register standard file and text commands, add command families, and explicitly grant optional capabilities such as network or model access.

```mermaid
flowchart LR
    Input["Shell program"] --> Work["Registered commands"]
    Work --> Output["Virtual files and byte streams"]
```

## Start with standard tools

```ts
import { Shell, standardCommands } from "@poe-platform/safe-bash";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";

const shell = new Shell({ fs: createMemoryFuseFileSystem() });
shell.use(standardCommands());
try {
  const result = await shell.exec("printf 'hello\n' | cat");
  console.log(result.stdout);
} finally {
  await shell.dispose();
}
```

`standardCommands()` supplies the core command set; `agentCommands()` composes a
broader selection. For a smaller surface, use individual command exports or one
of the families below. Registration checks for collisions; replacement is explicit.

| Work                          | Guide                                                                                                      |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Search and transform text     | [Search](search/README.md), [text programs](text-programs/README.md), [JSON queries](structured/README.md) |
| Encode, hash, and compress    | [Byte commands](bytes/README.md)                                                                           |
| Work with archives            | [Archive commands](archive/README.md)                                                                      |
| Combine and format records    | [Tables](table-text/README.md), [stream formatting](stream-format/README.md)                               |
| Inspect files and permissions | [Metadata](metadata/README.md), [tree](tree/README.md), [du](du/README.md)                                 |
| Use external capabilities     | [Network](network/README.md), [model calls](llm/README.md), [JavaScript](node/README.md)                   |

Commands receive the shell's filesystem, streams, environment, and cancellation.
Individual budgets cover their own work; setting one family limit does not cap
all shell execution. Filesystem access and optional host services come from the
application. See the [Safe Bash guide](../../README.md) for shell setup and scripts.
