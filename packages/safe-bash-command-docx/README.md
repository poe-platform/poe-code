# docx commands

Run Word document operations in a virtual filesystem using a built-in document engine.
Created, edited, and packed documents use bounded ZIP compression to keep XML-heavy
documents compact while preserving untouched XML and binary content.

```ts
import { docxCommands } from "@poe-platform/safe-bash/commands/docx";

shell.use(docxCommands());
```

The engine receives invocation arguments, cancellation signals, and the shell's native `FuseFileSystem`. File access and output stay within the virtual shell. Known edit refusals report the operation, a specific reason, and command guidance in stderr and JSON while keeping the input unchanged and publishing no edited document. For example, a paragraph containing an ordinary named bookmark requires inspecting it with `docx bookmarks list` and using `docx bookmarks remove` explicitly before retrying paragraph removal.

`docx fields set input.docx --field 1 --checked true -o checked.docx` fills an
enabled legacy `FORMCHECKBOX`; use `false` to clear it. `fields list` reports the
effective `checked` state, with the current override taking precedence over the
default. Labels, defaults and other form settings stay unchanged. The SDK and
ordered batches accept the same Boolean `checked` argument. Modern SDT checkboxes
continue to use `controls set`.

`docx revisions accept input.docx --all -o accepted.docx` and `revisions reject`
support complete, non-overlapping tracked text moves within one story. Accept
keeps the destination text; reject keeps the source. Both remove the paired move
wrappers and range markers while preserving paragraph/run formatting and unrelated
bookmarks. Select both sides together; partial, nested, overlapping, cross-story
or structurally unsupported moves fail before publication.

Create a text range directly from shell selectors. Offsets are zero-based Unicode
scalars (`🌊 Alpha` selects `Alpha` at `2..7`), and the input stays unchanged:

```sh
range=$(docx text range input.docx --paragraph 1 --start 2 --end 7)
docx bookmarks add input.docx --select "$range" --name release_point -o bookmarked.docx
```

Use `--run N` with `--paragraph N` for run-relative ranges, or `--select TOKEN`
for an inspected owner. `--json` returns `data.location`. Bookmarks and comments
use paragraph ranges; comments require whole-run boundaries. Recreate tokens
after editing the input. `docx help comments add` includes a shell example.

Set `limits.maxArgumentBytes` to bound the bytes admitted before the engine runs. The engine controls document input and output budgets. Both single-command and command-list factories are available for custom registration.

Explore command groups with `docx help tables`, `docx tables --help`, or
`docx help tables rows`. Group help lists matching commands and descriptions
without opening a document. Use `docx help tables split` for operation options;
`--json` returns the same help entries in the existing result format.

`docx tables set input.docx --table 1 --cell A1 --text Revised -o revised.docx`
assigns the whole cell: it rebuilds paragraphs, resets paragraph/run formatting,
and removes admitted native nested tables. Cell properties and merge spans remain
unless explicitly edited; fields, opaque content and other unsafe structures still
reject destructive replacement. To preserve paragraph/run formatting while replacing
matching text, use `docx text replace input.docx --table 1 --cell A1 --find Corner
--with Revised --all -o revised.docx`. Replacement text inherits the first matched
run's formatting, with optional explicit `--bold`/`--italic` overrides.

`docx notes list input.docx` and `notes get` show reusable selectors such as
`--kind endnote --note 1 (stored ID 2): Note text`. Copy `--kind endnote --note 1`
into `notes get` or `notes set`; the one-based ordinal is separate from the stored
Word ID. JSON results and location tokens retain their existing format.

Pass `engine` to use a custom document engine.
