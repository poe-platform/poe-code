# SVG renderer for Rust

Turn SVG charts into pixels, PNG images and vector PDFs without a browser,
network access or third-party Rust crates. Supply your own TrueType fonts;
the renderer reads only the SVG and font bytes passed to it.

```rust
use svg_renderer_rust::{font::Font, png, raster::{render, Options}};

let faces = [Font::new(font_bytes)?];
let image = render(svg, Options {
    scale: 2.0,
    max_pixels: 4_000_000,
    max_operations: 20_000_000,
    fonts: &faces,
})?;
let bytes = png::encode(&image, 8_000_000, Some(144.0))?;
```

| Capability | Support |
| --- | --- |
| Geometry | Rectangles, circles, ellipses, polygons, polylines and SVG paths |
| Paths | Absolute and relative lines, Bézier curves and elliptical arcs |
| Paint | CSS colors, linear/radial gradients, fill rules and opacity groups |
| Strokes | Width, caps, joins, miter limits and dash patterns |
| Text | TrueType outlines, anchors, baselines and supplied fallback fonts |
| Clipping | Transformed local `clipPath` shapes and nested SVG viewports |
| Images | Embedded PNG, JPEG, GIF first frames and BMP with alpha and aspect ratios |
| Output | RGBA, compressed PNG with optional PPI, vector PDF with transparency |

Font faces are regular, bold, italic, bold italic, then additional families and
fallbacks. Explicit font families select matching supplied faces, with per-glyph
fallback. A single face is sufficient. PNG and PDF use the shared first-party
DEFLATE encoder with third-party codec features disabled.

`pdf::render(svg, options, max_output_bytes)` preserves paths, gradient shadings,
transparency groups and embedded image objects. Text uses TrueType outline paths;
it is editable as geometry but is not searchable PDF text. Curves are flattened
within the renderer's geometric tolerance.

The renderer rejects unsupported drawing elements, masks, filters and external
image resources. CSS selector rules and repeating PDF gradients are not
implemented. SVG input, XML complexity, raster pixels, embedded images, glyphs,
compositing and operation counts are bounded. Encoders return complete artifacts
only after checking output limits.
