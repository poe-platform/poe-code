# svgo

Remove unnecessary SVG content before publishing an asset. `svgo` applies the SVGO 4 default preset: inline and minify styles, clean IDs and colors, remove redundant attributes, convert shapes, merge paths, and simplify transforms.

Choose the optimizer settings for the result you need; geometry rounding and supported transformations remain part of the output tradeoff.

```mermaid
flowchart LR
    Need["Generated SVG with redundant content"] --> Action["svgo: apply selected optimizations"]
    Action --> Result["A more compact asset for delivery"]
```

| Task                   | Command                                             |
| ---------------------- | --------------------------------------------------- |
| Write a smaller file   | `svgo diagram.svg -o small.svg --multipass -p 2`    |
| Load a config          | `svgo diagram.svg --config svgo.config.mjs`         |
| List plugins           | `svgo --show-plugins`                               |
| Encode a data URI      | `svgo -s '<svg/>' --datauri enc`                   |
| Choose line endings    | `svgo diagram.svg --eol crlf --final-newline`       |
| Suppress file statistics | `svgo diagram.svg --quiet`                       |
| Show SVGO version      | `svgo --version`                                   |
| Pretty-print output    | `svgo diagram.svg -o readable.svg --pretty`         |
| Optimize several files | `svgo a.svg b.svg -o optimized/`                    |
| Optimize a folder tree | `svgo -f assets -r --exclude '^draft' -o optimized` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { svgoCommands } from "@poe-platform/safe-bash/commands/svgo";

shell.use(svgoCommands());
const result = await shell.exec("svgo diagram.svg -o small.svg --multipass -p 2");
console.log(result.stdout);
```

## Behavior and limits

SVGO 4 configs select built-in plugins, preset overrides, parameters, and custom visitor plugins. Without `--config`, discovery searches the current virtual directory and its parents for `svgo.config.js`, `svgo.config.mjs`, then `svgo.config.cjs`. Relative imports resolve from the config file; command-line precision and formatting take precedence. Like the SVGO CLI, `--indent` overrides configured indentation only when `--pretty` is also supplied.

```js
// svgo.config.mjs in the shell filesystem
export default {
  plugins: [
    { name: "preset-default", params: { overrides: { removeMetadata: false } } },
    { name: "removeAttrs", params: { attrs: "data-editor-*" } }
  ]
};
```

Files are optimized in place unless outputs are selected; stdin and string inputs write to stdout. Explicit file inputs or `-` for stdin take precedence over `-s`/`--string`. Repeated `-s`/`--string` options select the final literal. `-s` also decodes SVG data URIs (base64, URI-encoded, or unencoded). `--datauri base64|enc|unenc` matches SVGO 4.1.0 CLI output, encoding the optimized SVG exactly once. Config `datauri` uses the same encoding; the CLI flag takes precedence. `--eol lf|crlf` selects line endings and `--final-newline` appends a missing final line break. Successful file writes report elapsed time and byte savings; `-q`/`--quiet` suppresses these messages without suppressing SVG output or errors. Output is plain text; `--no-color` is accepted. Multiple `-i` inputs pair with multiple `-o` outputs, with remaining inputs optimized in place. A single output directory (existing or ending in `/`) receives each input's basename. Folder inputs select `.svg` files case-insensitively; `-r` or `recursive: true` in the config includes subfolders and preserves their paths in the output folder. `-r` enables recursion even when the config sets `recursive: false`. `--exclude` accepts regular-expression patterns matched against filenames, not directory paths. Like unflagged JavaScript expressions, matching counts UTF-16 units: `^..\.svg$` excludes `🐱.svg`. Its `\s` and `\S` escapes use JavaScript whitespace, including nonbreaking spaces and U+FEFF, excluding U+0085. Its `\w` and `\W` escapes and `\b`/`\B` boundaries treat only ASCII letters, digits, and underscore as word characters. Its `\\d` and `\\D` escapes treat only ASCII `0`–`9` as digits. Directory symlinks are not traversed.

Quotas are disabled unless supplied by the caller. Omitted limits and explicit `Infinity` impose no policy cap. Finite input and output byte limits cover the entire batch. `--show-plugins` consumes no SVG input and respects the output byte limit even when the input limit is one byte. `limits.maxEntries` bounds explicit inputs and scanned directory entries when supplied; exclusion matching shares an optional `maxLayoutCost`. Folder discovery finishes before writes begin. Processing stops on the first error, retaining any files already optimized. Files in one invocation share the optimizer runtime and config module state; each new invocation starts fresh. Configs and plugins run in QuickJS with the shell’s virtual filesystem, never the host filesystem. The command adds no guest heap, CPU, elapsed-time, source, operation, or XML-depth quota. Config modules respect a supplied input file byte limit; output respects a supplied output byte limit. Caller cancellation and shared budgets remain active. Internal DTD subsets are rejected. It is not a sanitizer. Short options accept attached values: `-p2`, `-ia.svg`, `-s'<svg/>'`, `-oout.svg`, and `-fassets`. Use `--` before filenames beginning with a dash. CLI precision is clamped to 0–20. Indentation accepts integers (negative values use tabs), subject to the output and guest-memory limits, and multipass runs at most ten passes.

Shared memory admission covers incrementally decoded input, source bridge copies, collected JSON transport and parsed results, and encoded output. When the caller supplies a memory budget, the Node runtime also reserves the actual WebAssembly memory: its initial 16 MiB allocation and each subsequent growth, before allocation. Successful reservations remain held until the guest is disposed; refused growth propagates the original budget failure and leaves the current destination unchanged. These reservations overlap until each file finishes writing and are released on success, failure, or cancellation. Refused admission leaves that file’s destination unchanged. Existing filesystem contents, incoming stdin chunks, argument strings, and the static optimizer module are borrowed from their owners; copies made by the command are charged separately. Supplied input and output byte limits still apply independently. The shipped engine has a 2 GiB WebAssembly memory ceiling, a 5 MiB native stack, and an 80 KiB Asyncify stack; these are build constraints, not configurable command quotas.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
