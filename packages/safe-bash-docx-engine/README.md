# Inspect and edit Word documents

Extract a Word document's contents or make targeted changes as part of an automated workflow. This engine reads, creates, and edits DOCX packages without launching Word, so an application can process documents where a desktop editor is unavailable.

Safe Bash and document conversion share its package inspection and staged output handling. Use the engine when you need those operations in application code; use the shell command when the job fits a script. The `Document()` model starts with no paragraphs; adding text or a heading creates the first paragraph. Opening a document or supplying a template preserves its explicit blank paragraphs.

```mermaid
flowchart LR
    A["DOCX package"]
    B["Select and edit document content"]
    C["Validated output package"]
    A --> B --> C
```

| Work with          | Operations                                   |
| ------------------ | -------------------------------------------- |
| Text and structure | Paragraphs, runs, tables, lists, sections    |
| Review content     | Comments, revisions, bookmarks               |
| Visual content     | Images, charts, styles, formatting           |
| Templates          | Bindings and repeated content                |
| Package details    | Parts, relationships, properties, validation |

## Use it

Applications use the public [docx command](../safe-bash-command-docx/README.md):

```ts
import { docxCommands } from "@poe-platform/safe-bash/commands/docx";

// shell is your configured Safe Bash instance.
shell.use(docxCommands());
console.log((await shell.exec("docx schema text replace")).stdout);
```

The [usage guide](../../docs/docx/usage.md) covers selection, mutation, and publication. Generated `help` and `schema` describe individual operation arguments.

## Behavior and limits

Use `text replace --scope package --find "Mira Vale" --with "Reviewer 7" --all` for literal replacements across package XML text and attributes, including split runs, deleted text, revision and comment authors, properties, headers, footers, descriptions and custom XML. The SDK accepts the same `scope: "package"` option in `replaceDocumentText`. Matches stay within paragraph and revision/container boundaries; formatting, revision structure and unrelated parts remain intact. Binary content and relationship targets are retained. Protected or unsupported edits fail before output.

`Document.add_comment()` and `Run.mark_comment_range()` support overlapping and nested ordinary body-run ranges, including ranges across paragraphs. Each comment retains its own identity and metadata. Endpoints must belong to the same document and story; controlled content, tracked changes, fields, and comment-reference endpoints remain unsupported.

Supported edits include legacy text/checkbox form fields, cached results of arbitrary field kinds without executing instructions (including empty complex caches), modern comments, control fills, and tracked alignment changes. Replacing repeated items retires their obsolete classic comment bodies while preserving unrelated comments and pre-existing orphan bodies. Checkbox repeats can be filled, cleared, and refilled with different declared fonts for their checked and unchecked glyphs while retaining unrelated formatting. Table edits resolve cells inside content controls and custom XML wrappers, including legacy horizontal merges. Row and column insertion/removal preserve omitted edge slots and cell controls; repeating row controls retain their item structure. Missing or zero grid widths use automatic widths for new row cells. Merge/split preserves occupied rectangles in tables with omitted edge slots, and retains range markers and complex fields when document order is unchanged. Edits across separate cell wrappers or range boundaries fail before publication. Image insertion supports inline and floating placement. SVG insertion and replacement require an explicit raster fallback and retain both original byte streams; replacement preserves layout and unrelated owners. PNG inspection reports pixel dimensions separately from Word display extents; unsupported metadata retains diagnostics. Packing defaults to DEFLATE and accepts explicit STORE encoding.

`text replace` also supports literal body edits in unencrypted Word97–2003 `.doc` files with contiguous UTF-16 pieces and sufficient unused text storage. It preserves formatting, later stories and comment ranges, and publishes atomically. Compressed pieces, fields, protected documents, unsupported offset tables, edits across retained boundaries, and text growth beyond available storage reject before output. Other operations still require DOCX/DOTX.

This engine does not render Word documents. External links are inert. Filesystem access and publication authority must be supplied explicitly; unsupported atomic publication fails. Forced overwrite requires inode identity proof and rejects aliases of the input. Resource limits default to unlimited, and setting one leaves others unlimited. Use document budgets, archive limits, and cancellation for bounded work. Tracked text moves must be complete, non-overlapping, and within one story for accept/reject operations.

Validation rejects unknown OMML element names with the part and element location, including misspelled matrix elements. Valid matrix properties and other equation forms remain accepted. Validation covers selected structure and semantics, not full XML Schema conformance.

See [host limits and publication](../../docs/docx/usage.md#host-limits-and-publication).
