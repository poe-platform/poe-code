# Safe Bash

Give agents a familiar way to explore files, transform data, and produce documents inside your application. Safe Bash runs shell scripts and pipelines against the filesystem you supply, so an agent can combine commands to solve a task without your application implementing a separate tool for every combination. The standalone `sqlite3` command is not included.

Keep a task's inputs and generated files together in memory, mount storage you already use, or embed a shell in a browser tool. Your application chooses the available commands and explicitly connects network and runtime capabilities. The shell interpreter does not need a host Bash process.

```mermaid
flowchart LR
    App["Agent task: inspect, transform, create"] --> Shell["Compose commands in a script or pipeline"]
    Shell --> FS["Read inputs and save results in your filesystem"]
    Shell --> Services["Use the capabilities your application connects"]
    Shell --> Result["Return output and status to the application"]
```

| Build with it           | What you get                                                                                 |
| ----------------------- | -------------------------------------------------------------------------------------------- |
| Agent workspaces        | Let an agent discover and edit task files using familiar shell operations                    |
| Data pipelines          | Combine filters and queries into a workflow instead of adding a new application endpoint     |
| Document workflows      | Inspect, convert, and generate supported office and media formats in the same workspace      |
| Embedded terminals      | Offer shell workflows in Node, browsers, and Workers                                         |
| Controlled integrations | Choose available tools and storage, with explicit capability grants and configurable budgets |

## Run your first script

The public npm packages require a Node.js 22+ ESM application. Install a matching Safe Bash and SafeFS release from npm. If your project routes `@poe-platform` to another registry, use that project's registry setup or explicit npm tarball dependencies.

```sh
npm install @poe-platform/safe-bash @poe-platform/safe-fs
```

```ts
import {
  createMemoryFuseFileSystem,
  mkdirFusePath,
  writeFuseFile
} from "@poe-platform/safe-fs/core";
import { Shell, agentCommands } from "@poe-platform/safe-bash";

const fs = createMemoryFuseFileSystem();
const encoder = new TextEncoder();
await mkdirFusePath(fs, "/work");
await writeFuseFile(fs, "/work/names.txt", encoder.encode("Ada\nGrace\nAda\n"));
await writeFuseFile(
  fs,
  "/work/run.sh",
  encoder.encode(`#!/bin/sh
set -eu
sort names.txt | uniq > names.sorted.txt
printf 'Hello, %s!\\n' "$1"
cat names.sorted.txt
`)
);

const shell = new Shell({ fs, cwd: "/work" }).use(agentCommands());
try {
  const result = await shell.exec("sh run.sh reader");
  if (result.exitCode !== 0) throw new Error(result.stderr);
  console.log(result.stdout);
} finally {
  await shell.dispose();
}
```

```text
Hello, reader!
Ada
Grace
```

The script, input, and generated file stay in the supplied memory filesystem. Results contain `exitCode`, `stdout`, `stderr`, `stdoutBytes`, and `stderrBytes`. Use the byte fields for binary output.

`set -v` echoes subsequent input lines to stderr before expansion. `set -t` stops SDK scripts, script files, and shell stdin after the current complete input unit, including semicolon-separated commands and multiline compounds. As in Bash, `bash -c` and evaluated or sourced text do not stop between units for `-t`.

`shopt -s localvar_inherit` makes function locals inherit outer values and attributes, except the nameref attribute. `shopt -s localvar_unset` keeps an unset caller local hidden until its function returns. Both options default to off and persist in shell session snapshots.

## Choose your commands

`agentCommands()` supplies the general agent command collection. For a smaller selection, import the shell and individual plugins:

```ts
import { Shell } from "@poe-platform/safe-bash/shell";
import { treeCommands } from "@poe-platform/safe-bash/commands/tree";

const shell = new Shell({ fs }).use(treeCommands());
try {
  console.log((await shell.exec("tree /work")).stdout);
} finally {
  await shell.dispose();
}
```

Here `fs` is your supplied filesystem. Command plugins must be registered; shell builtins remain available. Duplicate registration fails unless replacement is explicit.

Registered commands and the `bash`, `sh`, and `zsh` interpreters appear as read-only executable files in `/bin` and `/usr/bin`. Listings follow plugin additions and removals without writing files to your filesystem. Existing files in those directories remain available with their original permissions; registered names cannot be overwritten through the shell. Missing directories are supplied as read-only views.

Use `compgen -c prefix` to discover current aliases, functions, builtins, registered commands, and executable files on `PATH`. `compgen -f prefix` and `compgen -d prefix` complete files and directories in your supplied filesystem. Mounted MCP tools participate when their executable directory is on `PATH`; a pathname prefix also discovers them directly, without calling the tools. Word lists, glob patterns, filters, affixes, function and command callbacks, and Bash 5.3's `compgen -V array` output are supported. Completion shares shell expansion, memory, filesystem, output, and cancellation limits. User, group, service, and hostname names come from the supplied `/etc/passwd`, `/etc/group`, `/etc/services`, and `HOSTFILE` (or `/etc/hosts`); absent databases produce no matches. Optional shell extensions contribute their live builtins, options, jobs, and signals. There is no interactive Readline binding table or stopped process state, so those categories are empty; Readline display options are accepted but do not alter `compgen` output.

| Workflow                   | Explore                                                                                                                                                                                                                                                 |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Find and inspect files     | [find](../safe-bash-command-find/README.md), [rg](../safe-bash-command-rg/README.md), [tree](../safe-bash-command-tree/README.md), [file](../safe-bash-command-file/README.md)                                                                          |
| Transform text             | [sed](../safe-bash-command-sed/README.md), [awk](../safe-bash-command-awk/README.md), [sort](../safe-bash-command-sort/README.md), [apply_patch](../safe-bash-command-apply-patch/README.md)                                                            |
| Query structured data      | [jq Wasm](../safe-bash-command-jq-wasm/README.md), [yq](../safe-bash-command-yq/README.md), [xq](../safe-bash-command-xq/README.md), [csvkit](../safe-bash-command-csvkit/README.md), [sqlite3](../safe-bash-command-sqlite3/README.md)                           |
| Convert and edit documents | [pandoc](../safe-bash-command-pandoc/README.md), [docx](../safe-bash-command-docx/README.md), [pptx](../safe-bash-command-pptx/README.md), [ssconvert](../safe-bash-command-ssconvert/README.md), [QPDF Wasm](../safe-bash-command-qpdf-wasm/README.md), [Poppler Wasm](../safe-bash-command-poppler-wasm/README.md) |
| Process images and media   | [Vega charts as SVG, PNG, PDF and offline HTML](../safe-bash-command-vega/README.md), [SCAD models, PNG, vector PDF and offline HTML](../safe-bash-command-openscad/README.md), [Lossless JPEG rotation and horizontal flipping](../safe-bash-command-jpegtran/README.md), [ImageMagick Wasm with PDF input](../safe-bash-command-imagemagick-wasm/README.md), [FFmpeg Wasm](../safe-bash-command-ffmpeg-wasm/README.md), [SoX Wasm](../safe-bash-command-sox-wasm/README.md) |
| Archive and encode         | [tar](../safe-bash-command-tar/README.md), [zip](../safe-bash-command-zip/README.md), [gzip](../safe-bash-command-gzip/README.md), [base64](../safe-bash-command-base64/README.md)                                                                      |
| Add external capabilities  | [curl](../safe-bash-command-curl/README.md), [Node](../safe-bash-command-node/README.md), [Python](../safe-bash-command-python/README.md), Ruby, [LLM](../safe-bash-command-llm/README.md), [Playwright](../safe-bash-command-playwright-cli/README.md) |

The [command guide](src/commands/README.md) explains command families. Each command page describes its supported flags and limitations. The Wasm commands use the same upstream implementations on Node, Bun, browsers and Web Workers. They follow upstream CLI behavior and use `limits.memoryBytes` for their Wasm memory ceiling; former engine-specific limits are rejected. Browsers require cross-origin isolation (COOP/COEP) and permission to create blob workers. For remote media, download with `curl -o input.mp4 URL`, then run `ffprobe input.mp4` or `ffmpeg -i input.mp4 ...`.

For font discovery, register `shell.use(fontconfigCommands())` from `@poe-platform/safe-bash/commands/fontconfig`. Supply Fontconfig configuration and fonts in the shell filesystem. The plugin provides `fc-list`, `fc-match`, `fc-scan`, `fc-query`, `fc-pattern` and `fc-cache`. Set `FONTCONFIG_FILE` to use a custom configuration.

For upstream libxml2 XML parsing, XPath, formatting and schema validation, import `xmllintCommands` from `@poe-platform/safe-bash/commands/xmllint-wasm` and register `shell.use(xmllintCommands({ replace: true }))`. This selects [xmllint Wasm](../safe-bash-command-xmllint-wasm/README.md) for `xmllint`; the existing `xml` and `xq` exports remain available.

For a lightweight base registry, use `baseAgentCommands` from `/registry`; it omits the default registry's GH/Git integration. Python hosts can import `pythonExecutorCommands({ createExecutor })` from `/commands/python/executor` to supply an interpreter. The default `pythonCommands()` runs source in a cancellable CPython WASI worker without a host Python installation. Ruby is available in Node through `/commands/ruby`. Node, Python, and Ruby companion library bundles use `libraries: [selection, ...]` and export `baseline` for their full selection. Select spreadsheet formats through `commands/ssconvert/core` and `commands/ssconvert/commands` with `commands/ssconvert/formats/csv` and `commands/ssconvert/formats/xlsx`; the neutral core installs only the formats you select. The compatibility `commands/ssconvert` entry retains its full format set.

## Stream output and keep sessions

By default, an execution buffers stdout and stderr. To send output directly to a sink without retaining result copies:

```ts
const result = await shell.exec("cat /work/names.txt", {
  captureOutput: false,
  stdout: {
    async write(bytes) {
      // Consume these bytes here, or copy them before retaining them.
      await destination.write(bytes);
    }
  }
});
```

`destination` is your application's byte sink. Writes are awaited for backpressure. Omitted sinks discard their streams in this mode, and result output fields are empty. Input process substitutions (`<(command)`) also use bounded pipes and stop their producer when the last reader closes. Streaming bounds transport buffers; individual commands, shell variables, command substitutions, and arrays can still retain data.

Each `shell.exec()` starts fresh shell state while filesystem changes persist. Use a session to retain variables, functions, aliases, arguments, the `getopts` parsing position, and the working directory. Snapshots preserve non-UTF-8 bytes in variable values, array values, and positional arguments through JSON persistence: text values remain strings, while byte-backed values are arrays of byte numbers. Array snapshots use `null` for retained slots whose values were cleared by `getopts`. Returned array snapshots are immutable and remain unchanged by later turns. With the default unlimited expansion budgets, unrelated turns reuse those snapshots without rebuilding their elements; explicit finite expansion budgets validate stored arrays on every turn.

```ts
const session = shell.createSession();
try {
  await session.exec("message=hello");
  console.log((await session.exec('printf "%s\\n" "$message"')).stdout);
} finally {
  await session.dispose();
}
```

Calls in a session run in submission order. A top-level `ERR` trap remains installed between calls on that live session until replaced or removed with `trap - ERR`. A shell created with `backgroundJobs: true` lets session turns return while jobs continue; use `jobs`, `wait`, `kill`, and `disown` to manage them. Select a job by `%1`, `%+`, `%-`, a unique `%command-prefix`, or `%?substring`. Use `jobs -pr` to list running child IDs, `jobs -n` to list changed jobs, or `jobs -x command args...` to substitute job specs with virtual child IDs before running a command. Redirect background output to files or supply persistent sinks. Disposing a session cancels and cleans up its owned jobs.

The same option enables `coproc [name] command`: `${name[0]}` reads its output, `${name[1]}` writes its input, and `${name_PID}` identifies the job (`COPROC` is the default name). Coprocesses use bounded pipes and share the background-job, pipeline-byte, output and cancellation limits. Duplicate a descriptor with `exec 3<&${name[0]}` to retain it after the job exits or pass it to a subshell.

To allow at most four concurrent background jobs per execution, use `new Shell({ fs, backgroundJobs: true, limits: { maxBackgroundJobs: 4 } })`. Nested scopes share the allowance; each session turn has its own. Excess launches reject with `ShellLimitError` before the refused job's expansions, redirects, or commands run. Jobs occupy slots through cleanup, including cancellation; completed jobs retain their `wait` statuses without occupying slots. Omission is unlimited, and zero rejects all background launches. Ordinary `shell.exec()` awaits its background jobs, including disowned jobs, before returning.

## Supply storage and capabilities

[SafeFS](../safe-fs/README.md) provides memory, real, mounted, overlay, read-only, S3, and WebDAV storage. Select the backend explicitly. Memory storage retains its payload in RAM; use an external backend for large working files.

Network commands require authorization for destinations and redirect hops. JavaScript, Python, browser, LLM, secret-store, and remote media integrations use their own explicit host configuration. A plugin's presence does not supply credentials or grant access to a service.

The root and command exports use portable byte APIs in Node, browsers, and Workers without installing `globalThis.Buffer`. Import `Shell` from `/node` for Node-specific runtime hosts and worker-backed timeout escalation. Native OCR is available on the platforms listed in the [OCR guide](../tesseract-rust/README.md). Each optional runtime has its own compatibility requirements.

## Add your own command

A command receives the shell context and returns an exit status. Its output can participate in ordinary pipelines:

```ts
import { writeText, type CommandDefinition } from "@poe-platform/safe-bash";

const greet: CommandDefinition = {
  name: "greet",
  async execute({ stdout }) {
    await writeText(stdout, "Hello from your application!\n");
    return { exitCode: 0 };
  }
};

shell.register(greet);
console.log((await shell.exec("greet")).stdout);
```

Handlers also receive arguments, stdin, stderr, working directory, environment, filesystem, and cancellation signal. Await output writes and pass the signal into host work. Use `context.invoke` for literal command arguments. Plugins group registrations; middleware wraps dispatch and must await or return `next()`. See the [command contract](src/contracts/command.md).

## Execution limits and compatibility

Set individual `limits` to bound source size, input/output bytes, commands, loops, expansions, filesystem operations, and other work. Omitted quotas are unlimited; setting one does not enable the rest. Command-family budgets are separate. `maxMemoryBytes` bounds live reservations made by cooperating commands through `CommandContext.memoryBudget`; nested commands and pipeline stages share the invocation allowance. It does not measure process RSS, filesystem backing, or runtime overhead. The [option types](src/shell/types.ts) and [streaming contract](src/contracts/streaming-execution.md) describe the controls.

Indexed arrays store sparse indices from `0` through `9223372036854775807` exactly, including across session snapshots. Array quotas account for stored elements and their values, rather than the largest index. Compound declarations such as `export jobs=(alpha beta)` retain their entries and export attribute in the current shell; array contents are not passed to child processes.

Conditional patterns and regular expressions honor `LC_ALL`, `LC_CTYPE`, `LC_COLLATE`, and `LANG`. Named classes use Unicode outside C/POSIX; single-character collating symbols and equivalence classes are supported. Language collation uses the runtime's `Intl.Collator`. Glob ranges keep Bash's default ASCII ordering; ERE ranges follow the selected collation.

Safe Bash implements a Bash-like language and command profiles, not complete Bash/POSIX or native-tool compatibility. There is no automatic fallback to installed host programs. The opt-in Node command is not a general Node.js installation, and `npm`/`npx` are not product commands.

Plugins, adapters, and runtime providers are trusted host code. Cancellation is cooperative and cannot undo completed side effects or stop uncooperative host work. Limits do not bound total process memory. Node's worker-backed timeout profile offers explicit escalation with its own restrictions; portable hosts supply their own policy. See [timeout](src/commands/timeout/README.md).
