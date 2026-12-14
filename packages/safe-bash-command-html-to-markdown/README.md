# html-to-markdown

Turn HTML into Markdown for agents, notes, and document pipelines. Preserve supported document structure while dropping markup that does not belong in the text output.

```mermaid
flowchart LR
    Input["HTML bytes"] --> Command["html-to-markdown"]
    Command --> Output["Markdown text"]
```

| Task                   | Use                                        |
| ---------------------- | ------------------------------------------ |
| Convert standard input | `html-to-markdown`                         |
| Save converted output  | `html-to-markdown < /page.html > /page.md` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { htmlToMarkdownCommands } from "@poe-platform/safe-bash/commands/html-to-markdown";

shell.use(htmlToMarkdownCommands());
const result = await shell.exec("html-to-markdown", {
  stdin: "<h1>Hello</h1><p>Read <strong>this</strong>.</p>"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Parsing and rendering share one page cache sized by SafeFS `defaultStorageCacheBytes`, with additional bounded integer-table entries. Caches allocate lazily and spill through the injected filesystem; their budgets do not bound total process memory. Large workloads require retained positioned reads/writes and owned cleanup; a memory filesystem still keeps spill data in RAM. Configure `maxInputBytes`, `maxWorkUnits`, and other limits for accepted workloads.

`Shell.exec` captures output by default. For large conversions, use `captureOutput: false` with a streaming stdout sink. Conversion does not fetch linked resources or execute page scripts.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
