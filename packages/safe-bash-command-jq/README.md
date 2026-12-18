# jq

Turn a large JSON response into the values the next command can use. `jq` selects fields, filters arrays, and reshapes objects, so API results and generated metadata do not need a custom parsing script for every workflow.

Emit plain strings for shell arguments or keep structured JSON when passing the result to another application step.

```mermaid
flowchart LR
    Input["An API response or JSON metadata document"] --> Action["Select, filter, and reshape its values"]
    Action --> Result["Focused JSON or strings for downstream use"]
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

`env` and `$ENV` read the invocation environment, not the host process. Local time formatting uses virtual `TZ`, defaulting to UTC. `input` and `inputs` consume the same virtual input stream. Use `jq -cn 'builtins'` to discover supported functions. `$JQ_BUILD_CONFIGURATION` describes this implementation as `safe-bash-command-jq (TypeScript)`; an explicit `--arg JQ_BUILD_CONFIGURATION custom` overrides it for that invocation.

Load a filter from a virtual file with `jq -ncf /program.jq` or `jq --from-file -n /program.jq`. The first program operand supplies the filename; flags may appear before it. Use `--` before a filename that starts with `-`.

Enable virtual-file modules with `-L /modules`. Import and include directives accept constant object metadata, including `search:"lib"` or `search:["lib","vendor"]`. These directories are searched before `-L`, relative to the importing file or the command working directory for inline filters. Module files are read only from the supplied filesystem.

Use `--unbuffered` to write and await each output result before processing the next input. Buffered raw output uses bounded 64 KiB staging.

Set `limits.maxSteps`, `maxOutputBytes`, and other structured-query limits for untrusted filters or large JSON. This implementation supports a defined jq language profile; unsupported functions or syntax fail explicitly.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
