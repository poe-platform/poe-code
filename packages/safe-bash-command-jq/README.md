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
| Show available options | `jq --help` |
| Inspect the build      | `jq --build-configuration` |
| Run filter test cases  | `jq --run-tests /cases.test` |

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

Load virtual-file modules with `import "name" as ns;` or `include "name";`. Lookup starts beside the importing file (the working directory for inline filters), then searches `$HOME/.jq`, `/usr/lib/jq`, and `/usr/lib`. Use `-L /modules` to replace the default library directories. A module `foo/bar` can live at `foo/bar.jq`, `foo/bar/jq/main.jq`, or `foo/bar/bar.jq`. A virtual `$HOME/.jq` file is loaded automatically.

Import and include directives accept constant object metadata, including `search:"lib"` or `search:["lib","vendor"]`, searched before the library directories. Relative paths use the importing file’s directory; `~/` uses virtual `HOME`, and `$ORIGIN/` uses virtual `/usr/bin`. Import JSON values with `import "data" as $d; $d` (also `$d::d`). A `module {description:"..."};` declaration supplies metadata for `"name" | modulemeta`, including dependency and function lists. All module reads use the supplied filesystem and share the source and value budgets.

`--build-configuration` prints the implementation metadata without reading input. `--help` describes the supported flags.

`--run-tests [file]` reads jq test cases from the virtual filesystem or stdin: a filter line, one JSON input line, expected JSON values on separate lines, then a blank line. Comments start with `#`. It reports each case and a summary, exiting 0 when all pass or 1 for failed or malformed cases. Precede a filter with `%%FAIL` and follow it with the expected compiler diagnostic to test compilation failures; use `%%FAIL IGNORE MSG` to ignore implementation-specific diagnostic text. Earlier input/output flags and variable bindings do not affect test mode; `-L` module directories still apply. Use `--skip n` and `--take n` after `--run-tests` to select cases. Test parsing, evaluation and reports retain the invocation’s input, value, source, step, result and output limits.

Force ANSI colors with `-C`; `JQ_COLORS` in the invocation environment customizes null, false, true, numbers, strings, arrays, objects, and keys using colon-separated SGR codes. For example, `JQ_COLORS=31:32:33:34:35:36:37:90 jq -cC .` selects a custom palette. Missing entries retain their defaults; `-M` disables colors. Escape bytes count toward `maxOutputBytes`.

Use `--unbuffered` to write and await each output result before processing the next input. Buffered raw output uses bounded 64 KiB staging.

Set `limits.maxSteps`, `maxOutputBytes`, and other structured-query limits for untrusted filters or large JSON. This implementation supports a defined jq language profile; unsupported functions or syntax fail explicitly.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
