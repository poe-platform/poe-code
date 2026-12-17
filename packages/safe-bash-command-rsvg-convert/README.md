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

PDF, PS and EPS accept multiple input files, one page per input. PNG and SVG accept one input. PS and EPS preserve opaque vectors and composite transparency on white. The input byte limit covers all input files together. DPI defaults to 96 and converts physical units; pixel dimensions stay unchanged. Lengths accept px (or no unit), in, cm, mm, pt and pc. Width/height resize the drawing; `-a` preserves its aspect ratio. Use `-z` for uniform zoom, or `-x`/`-y` for separate axes. With zoom, width/height limit the scaled size. Page dimensions must be supplied together; `--left` and `--top` position the drawing on that page. `-b` accepts CSS background colors, including alpha; the default is transparent. SVGs with percentage dimensions use their viewBox, and dimensionless SVGs use their graphical extents. PDF keeps supported shapes and text as vectors. Default limits are 4 MiB input, 10,000 SVG elements and 16 million pixels. Arcs, gradients, patterns, local references, embedded PNG/JPEG images, masks, clips, filters, markers, opacity, and nested viewports are supported. Advanced artwork is rasterized, including in PDF; simple diagrams retain vector shapes and searchable text. External files, network resources, scripts, and HTML foreign objects are unavailable. Output directories must exist.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
