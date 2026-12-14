# node

Run JavaScript with the same files, pipes, and commands as the virtual shell. Use CommonJS or ES modules for document generation and data processing through QuickJS-NG.

```mermaid
flowchart LR
    Input["JavaScript and virtual files"] --> Command["node"]
    Command --> Output["Script output and generated files"]
```

| Task                   | Use                            |
| ---------------------- | ------------------------------ |
| Evaluate an expression | `node -e 'console.log(2 + 3)'` |
| Run an ES module       | `node /report.mjs`             |
| Run a script           | `node /script.js`              |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { nodeCommands } from "@poe-platform/safe-bash/commands/node";

shell.use(nodeCommands());
const result = await shell.exec("node -e 'console.log(2 + 3)'");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

The runtime uses QuickJS-NG with supported Node-style modules, not the host Node executable. `fs` accesses the shell filesystem, and child-process helpers invoke registered virtual commands. ES modules, CommonJS, async code, and streams use the supported compatibility surface.

Supply bundled libraries explicitly; scripts do not install dependencies. The separate [Node libraries](../safe-bash-node-libraries/README.md) package offers document, ZIP, and rendering libraries. Defaults allow 64 MiB guest memory, 16 MiB source, 1 MiB output, 4 MiB per-file bytes, and 1,000 accounted operations. Set `limits.timeoutMs` for a wall-clock deadline, including filesystem waits. Set `limits.cpuTimeMs` for cumulative active execution time: it pauses during trusted host calls and module loading, then resumes with the remaining budget. Both time limits are disabled by default. Active time measures elapsed guest work, not OS CPU usage; synchronous host operations can still delay cancellation. These are runtime budgets, not a claim of complete process isolation; not every npm package or Node API is supported.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
