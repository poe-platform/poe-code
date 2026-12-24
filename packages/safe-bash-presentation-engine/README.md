# Inspect and edit PowerPoint packages

Inspect a slide deck or update its text, shapes, tables, and images as part of an automated workflow. The presentation engine works with PowerPoint packages without launching a desktop editor, making those operations available to shell and application tools.

Shared retained input and staged output let presentation commands work from the same package-handling machinery instead of each rebuilding the slide and relationship lifecycle.

```mermaid
flowchart LR
    A["PPTX package"]
    B["Inspect, select, and edit slides"]
    C["Published presentation or extracted content"]
    A --> B --> C
```

- Transitional (default) and Strict slide creation from scratch or a template of the same dialect, copying, ordering, and removal.
- Slide import and merge with source or destination theme colors and fonts.
- Text, tables, shapes, images, charts, and notes. Text-style inspection resolves sRGB, linear scRGB, HSL, preset, and saved system colors, including theme references and ordered color transforms. Translucent or unsupported colors remain explicitly unresolved.
- Binary PowerPoint 97–2003 text-box replacement with edit-chain and persistence-pointer relocation, retaining the `.ppt` format.
- Directed connectors: `beginMarker` (`headEnd`) and `endMarker` (`tailEnd`) in add/update/read, or `Connector.begin_marker` / `end_marker`. Values: `none`, `triangle`, `stealth`, `diamond`, `oval`, `arrow`. Omitted markers are preserved.
- Themes, layouts, masters, transitions, and supported animation edits.
- Retained inspection and extraction of media and opaque objects.
- Legacy and modern comment edits, including thread and reply selection.
- Equation inspection, insertion, replacement, and removal.
- Semantic validation and staged package rewrites.

## Use it

Applications register the public command plugin:

```ts
import { pptxCommands } from "@poe-platform/safe-bash/commands/pptx";

// shell is your configured Safe Bash instance.
shell.use(pptxCommands());
console.log((await shell.exec("pptx inspect slides.pptx")).stdout);
```

See the [presentation usage guide](../../docs/pptx/usage.md) for SDK creation, selection, and editing examples.

In the Python-style presentation model, `slide.has_notes_slide` checks for notes without creating them. Accessing `slide.notes_slide` creates notes when absent; use `slide.notes_slide.notes_text_frame.text` to read or replace speaker text while preserving other notes placeholders. Existing notes without a speaker-body text frame return `null` from `notes_text_frame`.

## Behavior and limits

For binary `.ppt`, use `pptx text replace deck.ppt --slide 1 --find "Overview" --with "Overview revised" --first --output revised.ppt`. The SDK equivalent is `replacePresentationText(bytes, { find: "Overview", with: "Overview revised", first: true, select: { kind: "slide", position: { coordinateSystem: "one-based", value: 1 } } }, context)`. This selects the first exact whole text-box match on that slide; body and notes substrings are untouched. Supported text boxes have a single paragraph, character-format run and language run. Their properties and coverage are preserved, together with unrelated records and streams. Encrypted files, nested OLE storages, extended DIFAT, additional text-range records, mixed runs and edits requiring new FAT sectors are rejected before publication. Other presentation operations remain PPTX-only.

Image insertion and replacement accept PNG, JPEG, GIF, BMP, TIFF, WMF, SVG and EMF. SVG and EMF insertion requires explicit width and height with stretch fit; vector bytes are retained without rendering or fetching external links. SVG document type declarations are rejected. Encoded image size follows configured document and archive limits, with no separate 32 MiB cap.

The engine edits packages; it does not render slides or fetch external links. New comments on slides with modern comments reuse an existing author identity. Equation replacement and removal select a single equation in one text body; replacement accepts the same bounded OMML as insertion and rejects nonempty cached fallbacks. Removal deletes the selected equation and its fallback. Limits are unlimited unless configured. Package reading and writing support ZIP64 member counts, sizes, and offsets within those limits. Buffered output must fit in a platform byte array; retained packing uses caller-owned storage for larger archives. Retained readers require `close()` and caller-owned storage; omitted cache sizes inherit SafeFS’s `defaultStorageCacheBytes`. This is a per-store allowance; simultaneous stores each add their own cache and working data. Memory filesystems retain backing data in RAM. Validation checks supported semantic rules, not XML schemas or complete PowerPoint conformance. Atomic output and multi-file publication require suitable host capabilities.

Text fitting uses supplied font metrics, including displayed uppercase glyphs for capitalization. Small capitals use full-size uppercase metrics as a conservative bound; the engine does not infer font-specific small-cap substitutions. Fitting preserves the original text and capitalization formatting.

See [pptx](../safe-bash-command-pptx/README.md) and [the exported presentation API](src/index.ts).
