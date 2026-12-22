# pptx

Review a presentation without stepping through every slide in a graphical editor. `pptx` exposes slide text, speaker notes, and document structure so an agent can find the material it needs before making supported edits.

Use it to audit a deck’s wording, collect notes, or update presentation objects from a script. Inspection and validation help distinguish the slide content from the package details that contain it.

```mermaid
flowchart LR
    Need["Presentation needing review"] --> Action["pptx: inspect text, notes, and objects"]
    Action --> Result["Material to review and targeted edits"]
```

| Task                    | Command                     |
| ----------------------- | --------------------------- |
| Inspect a presentation  | `pptx inspect slides.pptx`  |
| Read slide text         | `pptx text get slides.pptx` |
| Edit a binary PPT title | `pptx text replace slides.ppt --slide 1 --find "Overview" --with "Overview revised" --first --output revised.ppt` |
| Fit formatted text | `pptx text fit slides.pptx --slide 1 --shape Caption --metrics "$METRICS" --output fitted.pptx` |
| Edit a comment          | `pptx comments set slides.pptx --slide 1 --id ID --text "Reviewed" --in-place` |
| Replace an equation     | `pptx equations set slides.pptx --slide 1 --shape Formula --file formula.xml --in-place` |
| Remove an equation      | `pptx equations remove slides.pptx --slide 1 --shape Formula --in-place` |
| Direct a connector | `pptx connectors set slides.pptx --slide 1 --shape Route --end-marker triangle --in-place` |
| Validate a presentation | `pptx validate slides.pptx` |
| Create from a template | `pptx create --template design.potx --output deck.pptx` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { pptxCommands } from "@poe-platform/safe-bash/commands/pptx";

shell.use(pptxCommands());
const result = await shell.exec("pptx inspect slides.pptx");
console.log(result.stdout);
```

## Behavior and limits

Binary PowerPoint 97–2003 `.ppt` supports exact whole text-box replacement on an explicit slide with `--first`. The editor preserves OLE format, relocates edit and persistence pointers, and updates single-run text coverage. Unrelated streams, body/notes substrings, links and custom shows are preserved. Mixed runs, additional text-range records, encrypted files, nested OLE storages, extended DIFAT and edits requiring new FAT sectors are rejected before publication. Inspection and other operations remain PPTX-only.

Image insertion and replacement accept PNG, JPEG, GIF, BMP, TIFF, WMF, SVG and EMF. SVG and EMF insertion requires explicit width and height with stretch fit; vector bytes are retained without rendering or fetching external links. SVG document type declarations are rejected. Encoded image size follows configured document and archive limits, with no separate 32 MiB cap.

The built-in engine owns document operations; an optional `engine` binding can replace it. `limits.maxArgumentBytes` bounds argument admission. Large documents need caller-backed scratch storage; some operations still use buffered document models.

Modern threads and replies can be edited by ID or selector. Adding a comment to a slide with modern comments reuses an existing author identity. Equation set/remove requires exactly one equation in the selected shape; set accepts the same bounded OMML as add and rejects nonempty cached fallbacks. Remove deletes the equation and its fallback.

Connector add/set accept `--begin-marker` and `--end-marker`: `none`, `triangle`, `stealth`, `diamond`, `oval`, or `arrow`. Begin maps to DrawingML `headEnd`, end to `tailEnd`, including flipped connectors. List/get expose `beginMarker` and `endMarker`; omitted markers are preserved and new connectors default to `none`.

Useful operation groups include slide text, frames, runs and paragraphs; speaker notes; properties, tags and settings; sections and shows; objects and fonts; XML parts; and package extraction. Semantic validation does not claim XML Schema validation. Extraction can require an explicit partial-output policy when the host cannot publish a complete transaction.

Text fitting uses caller-supplied font metrics, including bullet glyphs. It preserves indentation, tabs, character spacing, baseline shifts and paragraph spacing, and supports multiple columns and vertical or rotated frames. Select a table cell with `--slide 1 --cell 2,3` (one-based); add `--shape NAME` when the slide has several tables. SDK `cell: { row, column }` coordinates are zero-based. Oblique rotation uses a conservative inscribed rectangle. Picture bullets, unavailable font metrics and advanced shaping still fail before output is published.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
