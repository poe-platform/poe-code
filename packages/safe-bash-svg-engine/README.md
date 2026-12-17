# SVG diagrams to PDF and PNG

Put an SVG diagram into a downloadable PNG or a PDF report without starting a browser. This renderer works without a DOM, host fonts, or network requests, making diagram conversion usable in server and Worker workflows.

PDF output keeps supported text searchable, so a generated diagram can remain useful for copying labels and finding content. The renderer targets diagram primitives; the supported subset below matters for more elaborate SVG artwork.

```mermaid
flowchart LR
    A["SVG diagram"]
    B["Primitive rendering"]
    C["PNG image or vector PDF"]
    A --> B --> C
```

| Feature  | Support                                                                    |
| -------- | -------------------------------------------------------------------------- |
| Geometry | Rectangles, circles, ellipses, lines, polygons, polylines, supported paths |
| Styling  | Solid colors with alpha, strokes, dashes, caps, joins                                 |
| Layout   | Groups, transforms, centered view boxes                                    |
| Text     | Nested spans, text strokes, generic font families and styles, character positioning and anchoring           |

## Use it

Within a workspace that provides the engine:

```ts
import { renderSvgDocument } from "safe-bash-svg-engine";

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="60">
  <rect x="1" y="1" width="158" height="58" fill="white" stroke="black"/>
  <text x="80" y="35" text-anchor="middle">Hello</text>
</svg>`;
const png = await renderSvgDocument(svg, "png", { maxPixels: 1_000_000 });
```

## Behavior and limits

This is a diagram renderer, not a browser layout engine. Filters, clipping, masks, markers, opacity attributes, nested viewports, elliptical arcs, external resources, and full CSS are unsupported. Text uses portable Helvetica, Times and Courier metrics, including bold and italic variants; host font discovery is not used. Stylesheets support type, class, ID, descendant and child selectors, inline styles and `!important`. Language switches select the first matching English (`en-US`) or unconditional child. Text supports `x`, `y`, `dx`, `dy` and `rotate` lists, letter/word spacing, `textLength` and `lengthAdjust`, and baseline shifts. Unsupported elements and selected unsupported properties fail explicitly. Defaults are 10,000 nodes, 16 million pixels, and 96 DPI; `signal` supports cancellation.

See [rsvg-convert](../safe-bash-command-rsvg-convert/README.md) for shell conversion.
