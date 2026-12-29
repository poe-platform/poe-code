# rsvg-convert

Make an SVG diagram usable in a destination that expects a PDF or image. `rsvg-convert` renders supported vector content into PDF, PNG, PS, EPS or SVG, saving a report workflow from a manual export step.

Use it for diagrams, generated charts, or other SVG assets that need to become document attachments or previews.

```mermaid
flowchart LR
    Need["SVG diagram ready to share"] --> Action["rsvg-convert: render PDF, PNG, PS, EPS or SVG"]
    Action --> Result["Asset accepted by the destination"]
```

| Task                | Command                                          |
| ------------------- | ------------------------------------------------ |
| Render a PNG        | `rsvg-convert -f png diagram.svg -o diagram.png` |
| Assemble PDF pages | `rsvg-convert -f pdf first.svg second.svg -o pages.pdf` |
| Export PostScript | `rsvg-convert -f ps diagram.svg -o diagram.ps` |
| Export EPS | `rsvg-convert -f eps diagram.svg -o diagram.eps` |
| Render SVG | `rsvg-convert -f svg diagram.svg -o rendered.svg` |
| Create a vector PDF | `rsvg-convert -f pdf diagram.svg -o diagram.pdf` |
| Fit a thumbnail | `rsvg-convert -w 320 -h 240 -a diagram.svg -o thumbnail.png` |
| Add a page and margins | `rsvg-convert -f pdf --page-width=210mm --page-height=297mm --width=180mm --left=15mm --top=15mm diagram.svg -o page.pdf` |
| Export a localized object | `rsvg-convert --export-id=chart --accept-language=fr --stylesheet=theme.css diagram.svg -o chart.png` |
| Set resolution and background | `rsvg-convert -d 300 -p 300 -b white diagram.svg -o print.png` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { rsvgConvertCommands } from "@poe-platform/safe-bash/commands/rsvg-convert";

shell.use(rsvgConvertCommands());
const result = await shell.exec("rsvg-convert -f png diagram.svg -o diagram.png");
console.log(result.stdout);
```

## Behavior and limits

Format names are case-insensitive: `-f PNG` and `--format=Png` select PNG. PDF, PS and EPS accept multiple input files, one page per input. PNG and SVG accept one input. PS and EPS preserve opaque vectors and composite transparency on white. The input byte limit covers all input files together. DPI defaults to 96 and converts physical units; pixel dimensions stay unchanged. Lengths accept px (or no unit), in, cm, mm, pt and pc. Width/height resize the drawing; `-a` preserves its aspect ratio. Use `-z` for uniform zoom, or `-x`/`-y` for separate axes. Zoom and DPI require positive, finite decimal numbers (including `+1`, `1.`, `1.5` and `1e0`); radix prefixes and whitespace inside the argument are rejected. With zoom, width/height limit the scaled size. Page dimensions must be supplied together; `--left` and `--top` position the drawing on that page. `-b` accepts CSS background colors, including alpha; the default is transparent. SVGs with percentage dimensions use their viewBox, and dimensionless SVGs use their graphical extents. PDF keeps supported shapes and text as vectors. `limits.maxInputBytes`, `maxElementBytes`, `maxNodes` and `maxPixels` are caller opt-in quotas; omitted values and `Infinity` impose no quota. The package no longer adds its former XML depth, execution-fuel or 256 MiB memory quotas. Its wasm32 address space is at most 4 GiB, with actual allocations constrained by the renderer, JavaScript and available host memory. The pinned upstream usvg parser retains implementation guards at depth 1,024 and roughly one million elements, including expanded references; these are separate from caller quotas and physical memory. Arcs, gradients, patterns, local references, embedded PNG/JPEG images, masks, clips, filters, markers, opacity, and nested viewports are supported. Advanced artwork is rasterized, including in PDF; simple diagrams retain vector shapes and searchable text. External files, network resources, scripts, and HTML foreign objects are unavailable. Output directories must exist. Long value options accept both `--name=value` and `--name value`. Each value option can be supplied only once, including through a different short or long alias; duplicates fail before input is read or output is written. Short value options accept attached or separate values, such as `-w320` or `-w 320`; a following input filename remains an operand. `-i`/`--export-id` extracts one object without its ancestor transforms or the outer SVG viewport scale, then applies the requested zoom and size. It retains inherited styles, local references and transforms within the selected subtree; `-s`/`--stylesheet` reads user CSS from the shell filesystem, sharing the input byte limit with the SVG. `-l`/`--accept-language` overrides the shell’s `LANGUAGE`, `LC_ALL`, `LC_MESSAGES` and `LANG` preferences. `SOURCE_DATE_EPOCH` supplies PDF CreationDate as nonnegative UNIX seconds. `--keep-image-data` (default) retains JPEG payloads and compressed PNG pixels in simple PDFs; `--no-keep-image-data` emits decoded, uncompressed image streams. Advanced effects still flatten their artwork. `-?`/`--help` prints usage without reading input; after `--`, these spellings are input filenames. `-v`/`--version` identifies the Safe Bash implementation and its librsvg option compatibility target. Caller-supplied limits remain enforced; `--unlimited` is unavailable.

The command reserves its decoded SVG/CSS strings, renderer working storage and
encoded output against the shell's shared memory budget before allocation, and
releases reservations after output completes or conversion fails or is cancelled.
A refused reservation preserves the destination and the owner's error. Filesystem
contents, incoming stdin chunks and output retained by the caller's sink belong
to their respective owners; immutable renderer fonts and compiled code are shared.
Caller-supplied input, element, node, pixel and output limits apply independently.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
