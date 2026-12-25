# pdftk

Build a finished PDF from documents and form data you already have. `pdftk` can assemble selected pages, fill a form, and add a stamp or background, so a document workflow does not need a separate manual editing step for each deliverable.

Use it for completed application forms, combined review packets, or stamped copies. Inspection and extraction commands also expose fields, attachments, and document information for the next step. `dump_data_fields` and `dump_data_fields_utf8` list child fields before their named parent groups, with one record per field regardless of its widget appearances. Choice options retain their export values as `FieldStateOption` and paired labels as `FieldStateOptionDisplay`, including empty labels.

```mermaid
flowchart LR
    Need["Source PDFs and completed form answers"] --> Action["pdftk: assemble, fill, or stamp"]
    Action --> Result["A finished PDF for delivery"]
```

| Task                    | Command                                                             |
| ----------------------- | ------------------------------------------------------------------- |
| Combine documents       | `pdftk first.pdf second.pdf cat output combined.pdf`                |
| Read form fields        | `pdftk form.pdf dump_data_fields`                                   |
| Fill and flatten a form | `pdftk form.pdf fill_form answers.fdf output completed.pdf flatten` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { pdftkCommands } from "@poe-platform/safe-bash/commands/pdftk";

shell.use(pdftkCommands());
const result = await shell.exec("pdftk first.pdf second.pdf cat output combined.pdf");
console.log(result.stdout);
```

## Behavior and limits

The built-in PDF engine uses retained inputs and caller-backed scratch storage selected by `TMPDIR`. Large jobs need external backing storage. Text fields and list boxes reuse horizontal composite font CMaps, Type3 encodings, and embedded simple-font encodings. Form text that cannot be represented by the selected font is rejected instead of being silently corrupted.

Use `do_ask` to confirm overwrites and retry incorrect input passwords, or `dont_ask` (the default) for unattended work. A filename or password set to `PROMPT` always reads an answer from the command's stdin. Answers are newline-delimited and limited to 4096 bytes; EOF fails instead of treating `PROMPT` as a literal value. Prompts and `verbose` progress go to stderr, preserving PDF and report bytes on stdout. The buffered `runPdftkCli` and `runPdftkCliSync` APIs accept the same answers through `options.stdin`; their PDF/data stdin still comes from `files.get("-")`. `pdftk --help` lists operations, range examples, and options.

`update_info_utf8` preserves metadata text literally, including strings such as `&#65;` and `&amp;`. Pair it with `dump_data_utf8` for UTF-8 round trips. `update_info` decodes XML entities once and pairs with `dump_data`. Both report encodings omit absent document IDs and preserve authored IDs, including all-zero bytes. Both preserve leading and trailing whitespace in `InfoValue` after removing one optional separator space after the colon; an empty value stores an empty string. Both skip incomplete or invalid bookmark records while applying other valid updates. Existing outlines remain intact if no valid replacement bookmarks are supplied. Bookmark records require a title, a positive level, and a nonnegative page number; page zero creates a heading without a navigation destination. Both report encodings use page zero for destinationless headings, preserving their hierarchy through report round trips. Page-label records require a positive new index, a positive start, and a supported numbering style (including `NoNumber`); the prefix is optional. Incomplete or invalid label records are skipped, preserving existing labels when no valid replacements remain.

Page handles and range selections support assembly and shuffling. Explicit handles must be unique: repeating `A=file.pdf` fails before replacing output, even for the same file. Distinct handles may refer to the same source file. `cat` and `shuffle` assign a fresh document ID unless `keep_first_id` or `keep_final_id` selects an input’s exact ID pair in declaration order. Ordinary rewrites retain identity; `burst` gives each output page a fresh ID. Each selected page keeps its source page label, including its numbering style, prefix, and number, even when pages are reversed, repeated, or interleaved across inputs. Bookmarks keep their source hierarchy and sibling order while destinations follow the selected pages. If an ancestor’s page is omitted, descendants attach to their nearest surviving source ancestor, or become root bookmarks. The first occurrence of each source page forms one bookmark tree, the second forms another, and so on; trees appear in the order their first selected page occurs. `cat` and `shuffle` omit the logical tag tree and marked-document flag, matching PDFtk, while retaining selected page content, annotations, and forms. Tagged inputs remain usable even with ID trees, cross-element references, external-stream marked content, or conflicting role/class definitions; the assembled output is not a tagged accessible PDF. Page attachments follow their selected pages without becoming document attachments. Document attachments with matching filenames keep the last input’s payload. Additional operations include `burst`, `stamp`, `background`, `attach_files`, `generate_fdf`, and metadata updates. Repeated selected pages retain independently fillable form fields. FDF command fills preserve rich-text values and ask the PDF viewer to regenerate their appearance; plain-text fills remove stale rich text. `generate_fdf` exports pushbuttons as empty PDF names, keeping them distinct from unchecked checkboxes; importing that export leaves a valueless pushbutton's value and appearance state absent. `cat` and `shuffle` omit XFA packets while retaining ordinary AcroForm fields; `burst` preserves the source XFA packets. `replacement_font /Courier` can select a form font; password-protected output defaults to 128-bit RC4 encryption, matching PDFtk. `encrypt_40bit` selects 40-bit RC4, and `encrypt_128bit` selects 128-bit RC4, and `encrypt_aes128` selects 128-bit AES (PDF revision 4); the last strength flag wins. Omitted user and owner passwords are empty, including when a strength flag enables encryption without passwords. Set `limits.maxMemoryBytes` or the shell’s `maxMemoryBytes` to bound cooperating working allocations. Filesystem backing and process overhead remain outside this allowance.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
