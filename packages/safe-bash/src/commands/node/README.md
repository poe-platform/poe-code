# JavaScript in Safe Bash

Use JavaScript for the part of a shell task that needs richer data manipulation or a document library. The `node` command works alongside virtual files, pipelines, and registered commands, so the script can keep its inputs and outputs in one workspace.

Your application selects the runtime and libraries. See their supported APIs before bringing an existing Node.js program into this environment.

```mermaid
flowchart LR
    Input["JavaScript source"] --> Work["Configured node command"]
    Work --> Output["Virtual files and output"]
```

## Register the command

With an existing `Shell` instance:

```ts
import { nodeCommands } from "@poe-platform/safe-bash/commands/node";

shell.use(nodeCommands());
const result = await shell.exec("node -e 'console.log(6 * 7)'");
```

The public command supports an embedded runtime and explicit runtime/provider
configurations. Host capabilities and library selection are part of that
configuration; running the command does not launch your system Node executable.

See the [Node command guide](../../../../safe-bash-command-node/README.md) for
runtime profiles, supported Node APIs, bundled library selection, file and module
loading, and limits. The [library catalog](../../../../safe-bash-node-libraries/README.md)
describes optional packages available to scripts.
