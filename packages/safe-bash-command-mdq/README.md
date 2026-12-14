# mdq

Extract the relevant section, table, link, or list item from Markdown. Query document structure and return Markdown, JSON, or plain text for the next step in an agent workflow.

```mermaid
flowchart LR
    Input["Markdown and structural query"] --> Command["mdq"]
    Command --> Output["Selected document content"]
```

| Task              | Use                                       |
| ----------------- | ----------------------------------------- |
| Read a section    | `mdq '# Authentication' /SPEC.md`         |
| Return JSON       | `mdq -o json '# Authentication' /SPEC.md` |
| Check for a match | `mdq -q '# Authentication' /SPEC.md`      |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { mdqCommands } from "@poe-platform/safe-bash/commands/mdq";

shell.use(mdqCommands());
const result = await shell.exec("mdq '# Authentication'", {
  stdin: "# Authentication\nUse a token.\n\n# Other\nMore text.\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Queries select sections, paragraphs, lists, links, images, code, frontmatter, and tables; `|` chains selections. Output preserves section structure. Exit status is 0 for a match, 1 for no match or a selection/parse failure, and 2 for argument errors.

The supported CLI profile targets mdq 0.10.0. Input and arguments require valid UTF-8. Documents are collected before selection; logical byte/work limits default to `Infinity`. Regex compilation caps are not configurable through invocation limits, which therefore do not bound all compilation costs.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
