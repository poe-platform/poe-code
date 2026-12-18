# col

Make terminal-formatted text usable as ordinary document content. Backspaces and overstrikes can leave captured output hard to search or quote; `col -b` keeps the final visible text and puts lines back into forward order.

Use it before saving a formatted report, searching its words, or including an excerpt in an agent prompt.

```mermaid
flowchart LR
    Input["Captured text with backspaces and overstrikes"] --> Action["Resolve overstrikes and line movement"]
    Action --> Result["Readable text to save, search, or quote"]
```

| Task                      | Use       |
| ------------------------- | --------- |
| Keep final overstrikes    | `col -b`  |
| Expand tabs               | `col -bx` |
| Preserve unknown controls | `col -p`  |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { colCommands } from "@poe-platform/safe-bash/commands/col";

shell.use(colCommands());
const result = await shell.exec("col -b", {
  stdin: "ab\bc\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

The first nonempty `LC_ALL`, `LC_CTYPE`, or `LANG` selects the character locale; an unset locale defaults to UTF-8. `C` and `POSIX` process ASCII and render every non-ASCII input byte as `\xNN`, including its effect on tabs and overstrikes. UTF-8 locales use a portable gnulib Unicode width table, independent of host libc locale data. Unicode whitespace advances the cursor by its display width and is emitted as ordinary spacing only before later text; trailing whitespace is dropped. Nonbreaking spaces remain text, and form feed is ignored even with `-p`. Other encodings are unsupported and fail before reading input. `-b` keeps the last overstrike, `-x` expands tabs, and `-f` preserves half-line movement. `-h` compresses spaces to tabs (the default); combining `-h` and `-x` is an error. Help, version, and option diagnostics follow util-linux 2.39.3; `-H`/`--help` and `-V`/`--version` exit immediately when encountered. `-l` controls retained lines; motion past flushed lines produces a warning. Input, output, retained-text, argument, and work quotas default to unlimited; supply finite `limits` for bounded workloads. Line-count validation charges the work quota incrementally, including leading ASCII whitespace and zeros, and yields for cancellation. Output buffers remain bounded, and flushing older lines releases their retained text. Malformed UTF-8 fails explicitly.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
