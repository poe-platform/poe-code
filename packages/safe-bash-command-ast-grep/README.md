# ast-grep

Find the code construct you want to change without manually sorting through every occurrence of its name. A structural pattern can select calls such as `console.log(...)` and capture their arguments, making API migrations and repeated refactors easier to express.

Inspect matches first, then apply the same rewrite to each selected expression. The pattern follows supported syntax rather than treating comments, strings, and calls as interchangeable text.

```mermaid
flowchart LR
    Input["An API pattern to migrate"] --> Action["Match syntax and capture arguments"]
    Action --> Result["Inspect matches or rewrite selected code"]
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

Supported languages include all ast-grep built-ins: Bash, C/C++, C#, CSS, Dart, Elixir, Go, Haskell, HCL, HTML, Java, JavaScript/JSX, JSON, Kotlin, Lua, Markdown, Nix, PHP, Python, Ruby, Rust, Scala, Solidity, Swift, TypeScript/TSX, and YAML. Files infer their language from the extension; stdin requires `--lang`. Patterns support named and variadic metavariables. YAML rules combine structural and relational matches. JavaScript and TypeScript rules support `kind: function_declaration`, including inside relational rules, and the [documented Tree-sitter aliases](../ts-ast/README.md#usage-notes). Original Lezer kind names remain supported. Other Tree-sitter kinds are not translated; `regex` uses JavaScript Unicode syntax rather than upstream Rust regex syntax.

Relational rules (`inside`, `has`, `follows`, `precedes`) search immediate syntax neighbors by default: the parent, direct children, or adjacent sibling. Set `stopBy: end` in the relation to search farther, or use a rule object to stop at the first matching boundary, including that node. For `has`, the boundary prunes only that descendant branch. Whitespace is skipped; comments and punctuation remain syntax neighbors.

Rewrites are previews until `-U`; updates commit one file at a time. Earlier edits remain if a later file fails. Project-config discovery and interactive approval are unavailable. Defaults bound input to 8 MiB, output to 16 MiB, files and matches to 10,000 each, and directory entries to 50,000. Synchronous matching has byte/count limits, not a CPU deadline. Exit codes: 0 for matches, 1 for no matches, 2 for errors.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
