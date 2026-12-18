# envsubst

Reuse a text template across environments without maintaining a separate copy for each one. `envsubst` fills variable placeholders from the shell invocation, making it useful for generated configuration, URLs, and report headers.

Select an allowed set of variables when other dollar-prefixed text must remain unchanged for a later processing step.

```mermaid
flowchart LR
    Input["A reusable template and environment values"] --> Action["Fill all or selected variable placeholders"]
    Action --> Result["Configuration or text for this run"]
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

Only `$VAR` and `${VAR}` references are expanded. A `SHELL-FORMAT` argument selects which variables may change; `-v` lists references instead of consuming a template. Values come from the shell invocation's environment. Replacement encoding and copying yield between bounded pieces so cancellation remains responsive even for a tiny template with large values. Input is processed incrementally, with completed substitutions written before EOF; only an unfinished variable reference is retained between chunks. Input and output byte limits are enforced as the stream is consumed, so a limit failure can leave an already-written prefix on stdout. Variable listings also count each name and newline against the output limit before building the list, and never read stdin. Limits default to `Infinity`; configure input, output, and argument byte bounds for large templates.

Help, version information, and option diagnostics reproduce GNU gettext-runtime 0.22.5's English output. The version banner identifies this compatibility target. Messages use the English/C fallback regardless of `LANG`, `LANGUAGE`, or `LC_*`: translation catalogs and host locale directories are not loaded.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
