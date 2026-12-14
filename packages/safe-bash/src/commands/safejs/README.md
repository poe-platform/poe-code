# SafeJS compatibility adapter

Keep code using the older SafeJS registration names connected to the current `node` command implementation. This adapter saves existing integrations from replacing their registration calls just to share the maintained command path.

Supply a SafeJS runtime when that interpreter is required, or use the command's embedded runtime path. The adapter does not add a separate `safejs` shell command.

```mermaid
flowchart LR
    Input["JavaScript source"] --> Work["Configured node command"]
    Work --> Output["Output and virtual-file effects"]
```

## Choose the current API

Prefer the `nodeCommands` API documented in the [Node command guide](../node/README.md).
The compatibility exports `safeJsCommands` and `createSafeJsCommands` register
only `node`; they do not add a `safejs` command or `js` alias.

```sh
node -e 'console.log("hello")'
```

Pass shell syntax to `shell.exec()` after registration. Omitting runtime options
uses the embedded command; a `runtime` option selects the supplied SafeJS hooks.
The adapter does not acquire host filesystem, process, environment, or network
access implicitly.

Command limits and SafeJS execution budgets are separate controls. Cancellation
cannot undo effects that already completed. This command integration does not
turn each shell invocation into a persistent REPL or automatically resume it
from interpreter checkpoints.

See [SafeJS](../../../../safe-js/README.md) for the interpreter API and
[the owning Node package](../../../../safe-bash-command-node/README.md) for
current command setup and compatibility limits.
