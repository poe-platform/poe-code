# Shell analysis

Find the tools a Bash script may call before choosing an execution environment. Get an inventory with source locations, inspect unresolved calls, and compare executable names against the tools your environment provides. Analysis never executes the script or reads its referenced files.

This private Node.js package is independent of Safe Bash. It uses the Tree-sitter Bash grammar through WebAssembly and has no Safe Bash dependency. It is not published and is not part of the root workspace build.

| Inspect | What you get |
| --- | --- |
| Commands and pipelines | Every discovered invocation, arguments, and a unique sorted tool list |
| Branches, loops, functions | Enclosing syntax recorded on each call, including unused function bodies |
| Substitutions and redirects | Calls inside `$()`, backticks, process substitutions, and expanding heredocs |
| Command launchers | Children of `env`, `timeout`, `sudo`, `nice`, `nohup`, `stdbuf`, `time`, `xargs`, and `find -exec` |
| Nested shell code | Literal shell `-c` strings, `eval`, traps, and supplied script files |
| Environment comparison | Missing executable names, with dynamic calls and other gaps reported separately |

```mermaid
flowchart LR
    Script[Bash source] --> Parse[Bash syntax tree]
    Parse --> Calls[Calls, locations, and uncertainty]
    Calls --> Compare[Compare executable inventory]
    Compare --> Report[Tools, missing names, and gaps]
```

## Use it locally

From the repository root:

```sh
npm --prefix packages/shell-analysis ci --ignore-scripts
npm --prefix packages/shell-analysis run build
```

```js
import { analyzeShell } from './packages/shell-analysis/dist/index.js';

const report = await analyzeShell(`
VERSION=$(git describe --tags)
curl "$URL" | jq '.items[]'
"$CONVERTER" output.json
`, {
  filename: 'build.sh',
  availableCommands: ['git', 'curl'],
});

console.log(report.tools);   // ['curl', 'git', 'jq']
console.log(report.missing); // ['jq']
console.log(report.complete); // false: $CONVERTER is unresolved
console.log(report.issues);  // diagnostic with the call's source location
```

Each call includes `name` (or `null`), `kind`, original `text`, literal `args` (unknown arguments are `null`), `location`, and `context`. Kinds distinguish tools, builtins, shell keywords, functions, availability probes, and unresolved names. Calls unwrapped from launchers share the launcher's original text and location. Locations use one-based lines and UTF-16 columns, and a zero-based UTF-16 `offset`.

`tools` lists executable requirements; `builtins` separately lists Bash builtin requirements. `availableCommands` accepts any iterable of exact executable names or paths. A name such as `curl` does not establish that `/opt/curl` exists. Omit the inventory to omit `missing`. This comparison assumes Bash's builtins; check the separate builtin list against an environment that implements only part of Bash.

For several scripts, call `analyzeShell` once per script and retain each result with its filename. The analyzer does not discover or read files implicitly:

```js
const files = {
  '/work/main.sh': 'source ./helpers.sh; download',
  '/work/helpers.sh': 'download() { curl https://example.com; }',
};

const report = await analyzeShell(files['/work/main.sh'], {
  filename: '/work/main.sh',
  cwd: '/work',
  files,
  availableCommands: ['curl'],
});
```

File keys and `cwd` use POSIX paths. `cwd` defaults to `.`; relative source paths resolve from it, not the directory of `filename`. Paths searched through `PATH` remain unresolved. Literal nested code gets a synthetic filename and a `via` location pointing to its caller. Sourced files retain their supplied filenames. Recursive sources and nested scripts stop with an explicit diagnostic after 32 levels.

## Interpret the result

The inventory is a conservative list of possible calls, not a prediction of the execution path. Calls after `exit`, in unreachable branches, and in unused functions are included. `context` records syntactic containers, not evaluated conditions or a complete call graph. Local functions are recognized in straightforward definition order; analysis does not simulate invoking their bodies with arguments.

`command -v rg` records a probe rather than a requirement. In a fallback such as `if command -v rg; then rg pattern; else grep pattern; fi`, both actual calls remain in the inventory. `missing: ['rg']` therefore means a possibly called executable is absent, not that the script necessarily fails.

`complete` means no analysis diagnostics were emitted within the supported model. It is **not** a guarantee that a script runs successfully, or a proof of all transitive subprocesses. Even a complete inventory does not check flags, versions, network access, permissions, filesystem behavior, libraries, or Safe Bash feature parity. Unknown arguments alone do not make an inventory incomplete unless they affect modeled command or code discovery.

## Known gaps

- **Dynamic values:** runtime command names, command output, arrays, indirect expansion, glob/brace expansion, and ANSI-C quoted command names remain unresolved. Straight-line scalar constants work; branch/loop value merging, function argument propagation, and exported-variable propagation to child shells are not implemented.
- **Shell state:** aliases, shell options, declaration attributes, changed working directories, and unavailable source files produce diagnostics where detected. Conditional function definitions, function effects, `unset`, and function lookup are approximated; they can produce extra executable candidates. Startup files, inherited aliases/functions, and interactive prompt hooks are outside the model.
- **Generated code:** dynamic `eval`, shell stdin/heredoc programs, `env -S`, `sudo` shell mode, and completion/mapfile callbacks remain unresolved. `find`/`xargs` replacement strings in nested programs are marked dynamic. Not every launcher or option spelling is modeled.
- **Other execution engines:** Python, Node, Ruby, Perl, awk, sed, build/package managers, SSH, and GNU Parallel are opaque execution boundaries. Their arguments and programs are not analyzed. This is an explicit list, not universal knowledge of every executable that can spawn a process; Git aliases/hooks and arbitrary tool plugins can also execute additional commands.
- **Parser limitations:** Tree-sitter Bash 0.25.1 does not reliably represent `coproc`, or command names joined across a backslash-newline (`cu\\` followed by `rl` on the next line). Those forms produce diagnostics. Syntax errors retain recoverable calls but make the result incomplete. Other shell dialects are not validated; non-Bash shells use the Bash grammar with a diagnostic.
- **Paths and compatibility:** direct executable paths stay exact and their contents/shebangs are not inspected. Missing-tool reports do not account for fallback branches. Tool presence does not establish flag or behavior compatibility.

## Verification

```sh
npm --prefix packages/shell-analysis test
npm --prefix packages/shell-analysis run lint
npm --prefix packages/shell-analysis run build
```

The retained corpus contains **1,000 distinct shell programs: 40 real tool invocations across 25 shell contexts**. Each has an independently authored expected tool set. Tests assert source uniqueness, exact inventories, successful environment comparisons, and absence of unexpected diagnostics. This is a syntax/context matrix, not 1,000 independently sampled real-world scripts or a measured accuracy percentage.

Additional focused tests cover quoting, source resolution, function/builtin distinction, launchers, dynamic-code diagnostics, state invalidation, source cycles, locations, and concurrent callers. Expected gaps are asserted as gaps, not counted as successful command resolution. Tests run entirely in memory and never execute the analyzed commands. CI installs, builds, lints, and runs these checks without publishing.
