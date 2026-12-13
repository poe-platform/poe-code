# docx

Reusable DOCX admission, inspection, editing and publication for Safe Bash
and document conversion. This engine is internal and bundled with its consumers;
use the public Safe Bash command export shown below. It does not render Word documents and has no standalone binary.
`RGBColor(red, green, blue)` supports factory calls and `new`, with immutable
components and the `RGBColor.from_string(hex)` helper.

```js
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";
import { Shell } from "@poe-platform/safe-bash";
import { docxCommands } from "@poe-platform/safe-bash/commands/docx";

const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(docxCommands());
try {
  console.log((await shell.exec("docx schema text replace")).stdout);
} finally {
  await shell.dispose();
}
```

Archive publication honors explicit SDK `encoding` options, including `store`.
Packing defaults to bounded DEFLATE compression; pass `encoding` in the packing
context to request STORE output.

`docx text` preserves Word symbol characters for Symbol `F0B1` (±), Symbol
`F061` (α), and Wingdings `F0FC` (✔), including their `00xx` spellings, in the
selected body or other stories. Unknown symbol fonts or codes fail explicitly
with `unsupported-profile` instead of returning silently incomplete text.

`docx images list input.docx --json` and `images get` report PNG `pixelWidth` and
`pixelHeight` from validated metadata, independently of Word's `widthEmu` and
`heightEmu` display extents. Metadata inspection checks PNG structure and checksums
without decoding pixels. Truncated, invalid, or unsupported image metadata keeps
pixel dimensions `null` with a diagnostic; original image bytes stay unchanged.

Formatting values support factory and constructor calls: `RGBColor(255, 0, 17)`
and `new RGBColor(255, 0, 17)`, or `Inches(1)` and `new Inches(1)`.
`Length`, `Emu`, `Inches`, `Pt`, `Cm`, `Mm`, and `Twips` retain immutable values
and unit accessors. Both length invocation styles support `instanceof` against
their helper and `Length`; RGB colors support `instanceof RGBColor`.

[Usage](../../docs/docx/usage.md) covers imports, explicit Safe Bash registration,
selection, mutation, and publication. Generated `help` and `schema` describe
operation arguments. `controls set --date 2026-01-05` preserves a stored numeric
Gregorian date format, including `M/d/yyyy` (displayed as `1/5/2026`), and stores UTC
midnight. Scalar SDK calls and ordered batches use the same date behavior.
`fields set` supports cached-result and update-flag edits for
`AUTHOR` and `CREATEDATE`, preserving field instructions without executing them.
`text replace` supports ordinary runs inside legacy smart-tag annotations, including
nested tags, while preserving annotation metadata. Matches cannot cross tag boundaries.
Classic comments anchored by a single reference support reading,
text updates, and removal, including removal with `--all`; incomplete ranges are rejected.
Appending a paragraph to a supported modern comment synchronizes its last-paragraph
metadata and reply links while preserving its durable identity and earlier content.
Plain text-box assignment retains paragraph identities, paragraph properties and
shape geometry; unsupported bindings remain preserve-only.
Scalar control fills discard balanced spelling and grammar hints within replaced
text, preserving control properties, formatting and proofing hints elsewhere.
Plain and rich-text fills can also discard an internal empty `_GoBack` caret
bookmark after checking package-wide references; named, referenced, nonempty
or crossing bookmarks remain protected.
Bookmark inspection and renaming support paragraph and document-body boundaries
without moving their markers. Reference policies also apply to these ranges;
unsafe, overlapping, or cross-story boundaries remain rejected.
The [test index](../../docs/docx/acceptance-matrix.md) links
to maintained regressions; the [specification](../../docs/specs/docx.md) describes
the proposed contract.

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
Direct tracked paragraph alignment changes also support accept/reject: accept
retains the current alignment, while reject restores the previous snapshot.
Malformed, nested, overlapping or unsupported property histories are refused.

Localizing an inherited header or footer with `--link-to-previous false` preserves
the original story and later sections. An unreferenced empty `_GoBack` cursor
bookmark stays in the original and is omitted from the copy. Other bookmarks,
referenced cursors, comments, permission ranges and review history are rejected
before publication when cloning would duplicate their identities.

`docx fields set input.docx --field 1 --result Ada -o filled.docx` fills an
enabled legacy `FORMTEXT` control's current value while preserving its form
definition, default and bookmarks. Regular single-line text supports empty and
Unicode values, subject to the declared maximum length. Disabled, locked,
nested, formatted and non-text controls are refused; document protection remains
enforced. The SDK and batch `fields.set` operation use the same rules.

## Configuration and environment

No product environment variables or configuration files are exposed. Host
`ArchiveContext` supplies `signal` and optional `limits` and `budget`.
Resources are unlimited by default. Each limit is optional; setting one leaves
omitted resources unlimited. Command engines accept optional `limits` and
`documentLimits`; I/O context may
provide `registerCleanup`. Archive limits are `maxArchiveBytes`, `maxEntryBytes`,
`maxTotalBytes`, `maxMembers`, `maxPathBytes`, `maxDepth`, `maxExtraBytes`,
`maxCommentBytes`, `maxRetainedBytes`, and `chunkSize`.
The [usage guide](../../docs/docx/usage.md#host-limits-and-publication) describes
host limits and document budgets. CLI `--limit NAME=VALUE` uses the same document
settings as the SDK and can raise or lower an earlier setting. Capabilities lists
finite limits; resources omitted from that list are unlimited. Template repeats
use `templateRepeatDepth` and `templateRepeatItems` in the document budget; both
default to `Infinity` and accept `--limit` overrides.

Filesystem and publication authority must be explicitly supplied as a native
`FuseFileSystem`. File publication uses retained directory entries and atomic
revision checks; unsupported providers refuse publication. Forced overwrite uses
native inode identity to reject input aliases, even when optional display identity
fields are absent; destinations without identity proof remain unsupported. Linked content
is inert; no ambient filesystem, network or native Office process is acquired.
Test-only `DOCX_SCHEMA_ROOT` and pinned `/usr/bin/xmllint` are required by the
optional schema research checks, not by runtime operations.
