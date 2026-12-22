# docx

Let a document workflow work on an existing Word file instead of rebuilding it from extracted plain text. `docx` exposes selections, bookmarks, comments, tables, form fields, and revisions as shell operations, giving an agent concrete targets for inspection and edits.

Use it to fill a supported form, replace text in a selected cell, or accept tracked changes and return an edited DOCX for the next reviewer.

```mermaid
flowchart LR
    Input["A Word document that needs a focused update"] --> Action["Inspect a selection and apply an operation"]
    Action --> Result["An edited document for the next reviewer"]
```

| Task                     | Use                                                                   |
| ------------------------ | --------------------------------------------------------------------- |
| Replace a name throughout a package | `docx text replace input.docx --scope package --find "Mira Vale" --with "Reviewer 7" --all -o reviewed.docx` |
| List bookmarks           | `docx bookmarks list input.docx`                                      |
| Accept tracked changes   | `docx revisions accept input.docx --all -o accepted.docx`             |
| Select a text range      | `docx text range input.docx --paragraph 1 --start 2 --end 7`          |
| Fill a legacy checkbox   | `docx fields set input.docx --field 1 --checked true -o checked.docx` |
| Explore table operations | `docx help tables`                                                    |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { docxCommands } from "@poe-platform/safe-bash/commands/docx";

shell.use(docxCommands());
const result = await shell.exec("docx bookmarks list input.docx");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

`batch` can mix utility edits such as `text.replace` with typed model operations in one ordered operation list. Later operations see earlier edits, and the document publishes once after every operation succeeds. Reacquire paragraph/run handles after a utility replaces their XML part; handles into unchanged parts remain valid.

`text replace --scope package` searches decoded XML text and attributes, including names split across ordinary or deleted runs, revision and comment authors, properties, headers, footers, descriptions and custom XML. Formatting, revision containers, unrelated parts, binary content and relationship targets remain intact. Matches do not cross paragraph or revision/container boundaries. Package scope rejects story selectors, review views, formatting overrides and tracking options; protected or unsupported edits fail before output.

Use `docx text replace source.doc --find Beta --with "Βήτα — café 🚀" --first -o edited.doc` for supported Word97–2003 binary documents. Literal body replacement preserves formatting, later stories and comment ranges. It requires contiguous Unicode pieces and available text storage; compressed, protected, field-bearing or unsupported binary layouts fail before output. Other operations and selectors require DOCX/DOTX.

Text ranges use zero-based Unicode scalar offsets. Bookmarks and comments use paragraph ranges; comments require whole-run boundaries. Recreate selection tokens after edits. Accepting or rejecting tracked moves requires complete, non-overlapping pairs within one story.

`tables set` replaces the whole cell, resetting paragraph/run formatting and removing admitted nested tables. Use `text replace --table 1 --cell A1 --find old --with new --all` to preserve matched formatting. Cell properties and merge spans remain unless explicitly edited. Note selectors use one-based ordinals, separate from stored Word IDs; `notes list` prints reusable selectors.

Use `fields set --result` to replace cached text of any existing field kind without executing its instruction, including a complex field with no cached result. Nested result fields and non-text content remain protected from flattening. Legacy checkboxes use `fields set --checked true|false`; modern content-control checkboxes use `controls set`. Created, edited, and packed documents use ZIP compression while preserving untouched XML and binary content.

Unsupported structural edits fail before publishing an output document and report a reason with command guidance. A custom `engine` can replace the built-in engine. Argument bytes are bounded separately from document input/output budgets. JSON file and stdin inputs stop reading at the smaller of the JSON (`xmlPartBytes`) and archive byte limits, before parsing or publishing a document. JSON failures also respect `serializedOutput` and `diagnosticBytes`: when a complete error envelope cannot fit, stdout stays empty and the command keeps its failure exit code and bounded stderr diagnostic.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
