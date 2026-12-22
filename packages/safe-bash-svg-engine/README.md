# SVG diagrams to PDF, PNG, PostScript and SVG

Put an SVG diagram into a downloadable PNG or a PDF report without starting a browser. This renderer works without a DOM, host fonts, or network requests, making diagram conversion usable in server and Worker workflows.

Pass an array of SVG strings to assemble PDF, PS or EPS pages in input order. PNG and SVG accept one document. Simple diagrams keep vector shapes and searchable text in PDF; PS and EPS retain opaque vector painting and composite transparency on white. Advanced artwork uses the bundled SVG rasterizer, including when embedded in a PDF. No browser or system font installation is needed.

```mermaid
flowchart LR
    A["SVG diagram"]
    B["Vector primitives or SVG artwork rendering"]
    C["PNG, SVG, PDF, PS or EPS"]
    A --> B --> C
```

| Feature  | Support                                                                    |
| -------- | -------------------------------------------------------------------------- |
| Geometry | Rectangles, circles, ellipses, lines, polygons, polylines, paths including elliptical arcs |
| Styling  | Solid colors (including space-separated RGB, slash alpha and HSL degree hues), gradients, patterns, opacity, masks, clips, filters, markers                                 |
| Layout   | Groups, transforms, percentage and font-relative lengths, view boxes, nested viewports, local use references                                    |
| Text     | Nested spans, text strokes, generic font families and styles, character positioning and anchoring           |

## Use it

Within a workspace that provides the engine:

```ts
import { renderSvgDocument } from "safe-bash-svg-engine";

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="60">
  <rect x="1" y="1" width="158" height="58" fill="white" stroke="black"/>
  <text x="80" y="35" text-anchor="middle">Hello</text>
</svg>`;
const png = await renderSvgDocument(svg, "png", {
  width: "320", height: "240", keepAspectRatio: true,
  backgroundColor: "white", maxPixels: 1_000_000
});
```

## Behavior and limits

Arcs, gradients, patterns, references, masks, clipping, filters, markers, opacity, nested viewports, and embedded PNG/JPEG data images render through the bundled SVG rasterizer. Advanced PDF artwork is embedded at the selected DPI. Zero-area path fills stay transparent, including gaps between dashed strokes. External files and network resources, scripts, and HTML foreign objects are unavailable. Latin-1 text uses portable Helvetica, Times and Courier metrics, including bold and italic variants. Text beyond Latin-1 uses the bundled SVG shaper and Liberation Sans font, rasterized in PDF; glyph coverage is limited to that font. Host font discovery is not used. Stylesheets support type, class, ID, descendant and child selectors, inline styles and `!important`. Set `acceptLanguage` to an HTTP Accept-Language value to select localized SVG content; the default is English. `stylesheet` applies user CSS, `exportId` crops to a selected object, and `sourceDateEpoch` sets PDF CreationDate from UNIX seconds. `keepImageData` defaults to true: simple PDFs retain JPEG payloads and compressed PNG pixels; false emits decoded, uncompressed image streams. Effects that require rasterization still flatten their artwork. Text supports `x`, `y`, `dx`, `dy` and `rotate` lists, letter/word spacing, `textLength` and `lengthAdjust`, and baseline shifts. Unsupported elements and selected unsupported properties fail explicitly. Defaults are 10,000 nodes, 16 million pixels, and 96 DPI; `signal` supports cancellation between rendering stages. Advanced rendering uses a fresh WebAssembly instance with a 256 MiB memory ceiling and a fixed execution budget. `width`/`height` accept CSS lengths, `zoom` or `xZoom`/`yZoom` scale the drawing, and `dpiX`/`dpiY` resolve physical units. Use `pageWidth`/`pageHeight` together with `left`/`top` for page placement. `backgroundColor` accepts CSS colors with alpha, or `none` and `None` for no background. Invalid background colors and SVG paint references used as backgrounds are rejected before rendering. Invalid SVG fill, stroke and color declarations are ignored, preserving inherited or lower-priority paint. Both the drawing and page remain subject to the pixel limit. Geometry resolves percentages against the viewport and `em`/`ex` against the computed font size; relative text positions use the bundled rasterizer. Percentage root dimensions fall back to the viewBox; SVGs without dimensions use their graphical extents.

The `safe-bash-svg-engine/rasterizer` entry point exposes synchronous `rasterizeSvg(source, scale)` RGBA pixels with the same isolated, metered WebAssembly renderer, without loading PDF or image codecs. Bundled fonts include Liberation Sans and DejaVu Sans regular/bold, so explicit DejaVu counter styling works without host font access.

`onAllocation(bytes)` admits working storage before parsing, rendering and encoding.
Keep its reservations until the returned bytes have been consumed, and release them
on errors and cancellation too. Admission includes overlapping XML/style/PDF
representations, pixel and encoder scratch, embedded images, and each WASM
instance's initial memory and growth. Representation allowances are conservative;
input strings and shared immutable fonts/compiled modules remain caller/module-owned.

See [rsvg-convert](../safe-bash-command-rsvg-convert/README.md) for shell conversion.
