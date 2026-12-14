# mdq

Give an agent the relevant part of a Markdown document instead of filling its context with the whole file. `mdq` selects sections, tables, links, and other structures, making it useful for answering a question from a long specification or extracting a checklist for a later step.

Return Markdown for reading, JSON for application logic, or plain text for another pipeline command.

```mermaid
flowchart LR
    Input["A long specification or Markdown report"] --> Action["Query the relevant document structures"]
    Action --> Result["Selected material for an answer or next action"]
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
