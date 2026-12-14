# jq

Query and reshape JSON in virtual files or pipelines. Select fields, filter arrays, calculate values, and emit compact JSON or plain strings for downstream commands.

```mermaid
flowchart LR
    Input["JSON and filter"] --> Command["jq"]
    Command --> Output["Transformed JSON or text"]
```

| Task                   | Use                            |
| ---------------------- | ------------------------------ |
| Select a field         | `jq '.name' /input.json`       |
| Print unquoted strings | `jq -r '.name' /input.json`    |
| Use compact output     | `jq -c '.items[]' /input.json` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { jqCommands } from "@poe-platform/safe-bash/commands/jq";

shell.use(jqCommands());
const result = await shell.exec("jq -r '.name'", {
  stdin: '{"name":"Alice"}'
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

`env` and `$ENV` read the invocation environment, not the host process. Local time formatting uses virtual `TZ`, defaulting to UTC. `input` and `inputs` consume the same virtual input stream. Use `jq -cn 'builtins'` to discover supported functions.

Set `limits.maxSteps`, `maxOutputBytes`, and other structured-query limits for untrusted filters or large JSON. This implementation supports a defined jq language profile; unsupported functions or syntax fail explicitly.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
