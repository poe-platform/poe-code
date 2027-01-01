# Per-render drawing styles

Use the same immutable style with Mermaid, Graphviz and Falstad. Omit it or pass
`defaultStyle` for the original SVG. A seed repeats the same strokes on redraw.

```ts
import { createDrawingStyle, defaultStyle, sketchStyle } from "@poe-platform/diagram-style";

renderMermaidSvg(source, { drawingStyle: sketchStyle });
renderSvg(layout, undefined, undefined, { drawingStyle: sketchStyle });
renderCircuit(circuit, state, { drawingStyle: sketchStyle });
mountCircuit(container, source, { drawingStyle: defaultStyle });

const notes = createDrawingStyle({
  ...sketchStyle, fontFamily: "Bradley Hand, cursive", ink: "#263c55", seed: 42
});
```

Supply only the properties you want to change. For example,
`createDrawingStyle({ fontFamily: "Georgia" })` leaves geometry alone.
Colors use `#RRGGBB`. Sketch embeds Gallery Ink in SVGs with text; custom fonts
must be available to the viewer. Live renderers that load Gallery Ink once can
use `styleSvg(svg, { embedFont: false })` to omit its data on redraw. Apply a style once
to generated SVG. The style hook accepts trusted code and does not sanitize SVG.
