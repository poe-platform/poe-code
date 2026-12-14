# envsubst

Fill text templates from shell environment variables. Replace every placeholder or allow only a selected set, leaving the rest of the template intact.

```mermaid
flowchart LR
    Input["Template and environment"] --> Command["envsubst"]
    Command --> Output["Expanded text"]
```

| Task                      | Use                         |
| ------------------------- | --------------------------- |
| Expand placeholders       | `envsubst`                  |
| Expand selected names     | `envsubst '$HOST $PORT'`    |
| List referenced variables | `envsubst -v '$HOST $PORT'` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { envsubstCommands } from "@poe-platform/safe-bash/commands/envsubst";

shell.use(envsubstCommands());
const result = await shell.exec("PORT=8080 envsubst", {
  stdin: "listen $PORT\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Only `$VAR` and `${VAR}` references are expanded. A `SHELL-FORMAT` argument selects which variables may change; `-v` lists references instead of consuming a template. Values come from the shell invocation's environment. Limits default to `Infinity`; configure input, output, and work bounds for large templates.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
