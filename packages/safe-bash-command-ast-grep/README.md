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

`run` accepts either `-p/--pattern` or `-k/--kind`. With a pattern, `--selector KIND` selects a subtree from its surrounding syntax: `sg -p 'const x = f($X)' --selector call_expression example.ts` searches for the call. `--strictness` accepts `cst`, `smart` (default), `ast`, `relaxed`, `signature`, or `template`; `signature` ignores leaf text. Kind searches use the same exact kinds and aliases as YAML rules, for example `sg -k call_expression example.ts`. Kind searches can also rewrite with `-r` and `-U`. `--kind` conflicts with pattern, selector, and strictness; scan matchers belong in YAML rules.

This virtual-filesystem plugin exposes `run` and `scan`. Upstream project generation (`new`), rule-test management (`test`), language-server (`lsp`), and completion generation (`completions`) are outside its search/rewrite interface. ESQuery compound kind selectors and flags absent from `--help` are unsupported; unknown flags return status 2. It does not launch host processes or discover host project configuration.

Supported languages include all ast-grep built-ins: Bash, C/C++, C#, CSS, Dart, Elixir, Go, Haskell, HCL, HTML, Java, JavaScript/JSX, JSON, Kotlin, Lua, Markdown, Nix, PHP, Python, Ruby, Rust, Scala, Solidity, Swift, TypeScript/TSX, and YAML. Files infer their language from the extension; `--lang` filters source files before reading them, leaving unknown extensions and other languages untouched. Stdin requires `--lang` and is parsed directly in that language. Embedded-language extraction, such as TypeScript inside HTML, is unsupported. Patterns support named and variadic metavariables. YAML rules combine structural and relational matches, contextual patterns (`context`, `selector`, `strictness`), `nthChild`, exact `range`, and reusable `utils` referenced with `matches`. Capture `constraints` narrow matches; `files` and `ignores` filter rule paths. Relations accept `stopBy` boundaries, with `field` selecting a child role for `has` and `inside`.

Rule fixes accept a string or `{template, expandStart, expandEnd}`; a titled list uses its first fix for automatic updates. `transform` supports substring, regex replacement, case conversion, and recursive `rewriters`, including shorthand expressions. Transformed values are available in fixes, messages, and JSON metadata. Metadata, documentation URLs, notes, and label configuration can accompany rules. Utility/transform cycles are rejected, recursive rewriting is limited to 64 levels, and transformed output uses the command's output byte limit. JavaScript and TypeScript rules support `kind: function_declaration`, including inside relational rules, and the [documented Tree-sitter aliases](../ts-ast/README.md#usage-notes). Original Lezer kind names remain supported. Other Tree-sitter kinds are not translated; `regex` uses JavaScript Unicode syntax rather than upstream Rust regex syntax.

Relational rules (`inside`, `has`, `follows`, `precedes`) search immediate syntax neighbors by default: the parent, direct children, or adjacent sibling. Set `stopBy: end` in the relation to search farther, or use a rule object to stop at the first matching boundary, including that node. For `has`, the boundary prunes only that descendant branch. Whitespace is skipped; comments and punctuation remain syntax neighbors.

In run-mode rewrites, absent named captures (`$NAME` or `$$$NAME`) expand to empty text; defined captures retain their source text. YAML rule fixes still reject unknown captures. Rewrites show line diffs until `-U`; updates commit one file at a time, including with JSON output. Text updates report the applied count on stderr. Multiline replacements inherit the matched line's space indentation; captured fragments adjust to their indentation in the template. Capture expansion, added indentation, and the combined preview/update size are checked against the remaining output byte limit before building the expanded output; a rejected update leaves that file unchanged. Earlier edits remain if a later file fails. Project-config discovery and interactive approval are unavailable. Defaults bound input to 8 MiB, output to 16 MiB, files and matches to 10,000 each, and directory entries to 50,000. Matching stops at the first accepted match beyond the cumulative match limit across files and rules, returning the existing limit error. It does not collect later matches or their captures. Synchronous matching has byte/count limits, not a CPU deadline. `run` exits 0 for matches and 1 for no matches. `scan` exits 1 for outstanding `error` diagnostics and 0 otherwise, including no matches; `-U` excludes fixed diagnostics. Invalid arguments and execution errors exit 2.

Searches skip hidden files and directories and honor virtual `.ignore`, repository `.gitignore`, `.git/info/exclude`, and global Git excludes. Parent ignore files apply unless disabled. Use repeatable `--no-ignore hidden|dot|exclude|global|parent|vcs` to disable individual categories; for example, `sg -p x --no-ignore hidden --no-ignore vcs`. Explicit file paths remain searchable. `--follow` follows virtual symlinks and reports broken links and directory loops. Ignore and Git configuration reads share the input byte budget; all discovery stays within the supplied filesystem.

`--globs` filters file and directory paths in argument order: the last matching glob wins and overrides ignore and hidden-file filtering. Prefix a glob with `!` to exclude it; a later include matching that path can select it again. Excluded directories are not entered: `--globs '!skip'` skips directories named `skip` at any depth, and `--globs '!src/skip'` skips that directory relative to the working directory. Their descendants are neither searched nor updated, even if a later glob matches a descendant. When any include glob is supplied, unmatched files are excluded; unmatched directories remain traversable.

`--json` emits pretty JSON and leaves following arguments as paths, including directories named `pretty`, `compact`, or `stream`. Select another format with `--json=compact` or `--json=stream`. For `run`, `-A`, `-B`, and `-C` include context in each JSON record’s `lines` without changing its match range. Context is clipped to the source and counts toward the output byte limit. Records include native language names, Unicode `charCount`, and replacement byte offsets; records without captures omit `metaVariables`.

Scan honors `ast-grep-ignore` comments before reporting diagnostics or building fixes. A comment such as `// ast-grep-ignore: log` suppresses only rule `log` on the following line; a trailing directive suppresses the preceding statement’s start line. Comma-separated IDs, block comments, bare directives for all rules, and first-line directives followed by a blank line for the whole file are supported. Mentions inside prose or strings do not suppress matches. `run` searches and rewrites remain unaffected.

Scan rules accept `off`, `hint` (the default), `info`, `warning`, and `error` severity. File scans skip `off` rules, including their fixes. As in upstream 0.45.3, stdin scans still report `off` matches; stdin cannot be updated. Diagnostic messages expand captured metavariables, with missing captures expanding to empty text; notes remain literal. JSON includes the note or `null` when absent. Text diagnostics show source locations and carets, with `hint` and `info` displayed as `help` and `note`. Diff comparisons have a one-second time limit.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
