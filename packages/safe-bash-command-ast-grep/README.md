# ast-grep

Find code by its syntax and rewrite matched expressions. Use structural patterns when ordinary text search cannot distinguish a call from a comment or string.

```mermaid
flowchart LR
    Input["Code and structural pattern"] --> Command["ast-grep"]
    Command --> Output["Matches or edited code"]
```

| Task          | Use                                                                        |
| ------------- | -------------------------------------------------------------------------- |
| Find calls    | `sg -p 'console.log($VALUE)' --json example.ts`                            |
| Rewrite calls | `sg run -p 'console.log($$$ARGS)' -r 'logger.info($$$ARGS)' -U example.ts` |
| Apply rules   | `sg scan -r rules.yml`                                                     |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { astGrepCommands } from "@poe-platform/safe-bash/commands/ast-grep";

shell.use(astGrepCommands());
const result = await shell.exec("sg -p 'console.log($VALUE)' --json example.ts");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Supported languages are TypeScript, TSX, JavaScript, JSX, JSON, YAML, HTML, and CSS. Files infer their language from the extension; stdin requires `--lang`. Patterns support named and variadic metavariables. YAML rules combine structural and relational matches.

Rewrites are previews until `-U`; updates commit one file at a time. Earlier edits remain if a later file fails. Project-config discovery and interactive approval are unavailable. Defaults bound input to 8 MiB, output to 16 MiB, files and matches to 10,000 each, and directory entries to 50,000. Synchronous matching has byte/count limits, not a CPU deadline. Exit codes: 0 for matches, 1 for no matches, 2 for errors.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
