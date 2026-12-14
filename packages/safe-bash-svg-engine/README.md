# SVG diagrams to PDF and PNG

Convert SVG diagrams into portable images or vector PDFs without a DOM, host fonts, or network requests. The renderer handles diagram primitives and keeps PDF text searchable.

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
| Styling  | Solid colors, strokes, dashes, caps, joins                                 |
| Layout   | Groups, transforms, centered view boxes                                    |
| Text     | Plain text with start/middle/end anchoring and Helvetica metrics           |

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

This is a diagram renderer, not a browser layout engine. Filters, clipping, masks, markers, opacity, nested viewports, text spans, elliptical arcs, external resources, and full CSS are unsupported. Unsupported elements and selected unsupported properties fail explicitly. Defaults are 10,000 nodes, 16 million pixels, and 96 DPI; `signal` supports cancellation.

See [rsvg-convert](../safe-bash-command-rsvg-convert/README.md) for shell conversion.
