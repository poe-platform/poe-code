# Drawing regression fixtures

`large-drawing.xlsx` derives from the textbox01/group package with one generated
100,000 × 100,000 pixel rectangle. It exercises viewport-sized SVG rendering
without allocating a full-object raster; rotation/flip tests retain its original
geometry and Excel bytes. This is a generated regression fixture.

Original XlsxWriter image and text-box comparison workbooks from commit `032be2e935ccc5cd1be4ba8711233c8ba5dcfbbb`:
https://github.com/jmcnamara/XlsxWriter/tree/032be2e935ccc5cd1be4ba8711233c8ba5dcfbbb/xlsxwriter/test/comparison/xlsx_files

Distributed under XlsxWriter's BSD-2-Clause license, reproduced in
`../../../src/commands/spreadsheet/LICENSE.XlsxWriter`. These unchanged inputs cover drawing relationship and
binary preservation through JSON, editing, worksheet copying and XLSX export.

Rendering checks also use the original image01, image02, image10 and image15 placement/size expectations, including offsets and custom row/column sizes from the matching upstream Python comparison tests. Image03–06 cover raster formats, stacking and mixed live charts.

The original textbox32 workbook and its comparison test cover a text box linked to Sheet2!A1. Text-link regression tests also cover sheet renames, row/column changes, deletion, namespace aliases, atomic failure, and unchanged JSON/XLSX bytes.

All original textbox01–43 workbooks are retained for the Rust text-box renderer.
Style and layout assertions use the matching upstream Python inputs: fill,
outline, font, wrapping, paragraph alignment and vertical text. Textbox27 also
covers a genuine chart-sheet tab; it must survive JSON and edited XLSX export.

`preset-geometry.xlsx` is a derived gallery: the unchanged worksheet/package
from textbox01 contains 187 individually anchored shapes using the preset names
from Apache POI's definitions at `52401ba0d834014c098a60873f24022ee401df3f`.
The drawing XML has explicit pastel fills, outlines and centered labels. The
first 16 shapes cover common geometry; the remainder cover every other preset.
This is a generated regression fixture, not an original Excel comparison file.
Apache POI source provenance and licensing are in `office-package-rust/README.md`.

`theme-style.xlsx` is derived from textbox01 with six generated, individually
anchored shapes. They exercise fill/line style references, the original Office
theme's two linear gradients, background fill indices, direct no-fill/outline
overrides, and explicit colors. The original package and theme stay unchanged.
Color math follows Apache POI `DrawPaint` at the same pinned commit above; native
checks also port `TestXSLFColor.testSchemeColor` and test linear shade/tint,
saturation, transparency, malformed indices and independent property overrides.

`text-style.xlsx` is another derived textbox01 package with eight generated
shapes. It covers major/minor theme font references, explicit run faces/colors,
major font aliases, level-three paragraph defaults, transparent automatic versus
authored ink, and placeholder color opacity. Theme font lookup follows Apache
POI `XSLFTextRun` at the pinned commit above; native checks port the explicit
Arial/red overrides from `TestXSLFTextRun.testRunProperties`. Long inherited
font names with thousands of empty runs exercise bounded style allocation.

`connector.xlsx` replaces textbox01’s drawing with a straight worksheet
connector. `connectors.xlsx` uses the same original package/theme with sixteen
generated connector cases and worksheet labels: straight, elbow and Bézier
routes, horizontal/vertical axes, five marker types, flips, rotation, theme
paint, thin outlines and dashes. Native tests cover all ten POI line/connector
presets, every end type, explicit/theme override precedence and unchanged Excel
bytes. Endpoint tangent and hairline cases reuse the existing Rust presentation
engine’s expectations. Stealth markers use the DrawingML 60% notch; diamond and
oval markers are centered on the endpoint, as in LibreOffice’s
`oox/source/drawingml/lineproperties.cxx` at
`8d2c7f9d472e7445b58f10df5fb1a365ebbb5573`.


`group.xlsx` is derived from textbox01 with two generated rounded rectangles
inside one absolute-anchored group. `groups.xlsx` uses image06's original
package, image and chart with six generated groups: scaled shapes, a rotated
and flipped nested group, a picture between shapes, a live chart, linked text
from textbox32, and rotated child overflow. Chart data is moved to M1:M5;
M6 supplies the linked text. Merged worksheet labels keep the gallery readable.
These are generated regression fixtures, not original Excel comparison files.
Group coordinate mapping and the nested 10–90% / 20–80% regression follow
Apache POI `DrawGroupShape` and `TestXSSFDrawing.testGroupShape` at the pinned
commit above, including identity scaling on zero interior axes. Native checks
also cover mixed charts, namespace aliases, hidden/alternate children, live
AST sheet renames, viewport clipping, missing offscreen assets, unique paint
IDs, malformed transforms, nesting/work limits and unchanged JSON/Excel bytes.


`outlines.xlsx` derives from the connector gallery's textbox01 package with
twelve generated, uniquely identified connectors and merged worksheet labels.
It covers flat/round/square caps, an unadorned zero-width hairline, distinct dot
and system-dot patterns, custom dashes using integer and percentage lengths,
round/bevel/miter joins and inherited theme caps/joins. The theme line entries
have round caps and bevel joins; other theme properties stay unchanged.
Cap expectations port `TestXSLFSimpleShape.testLine` from the pinned Apache POI
commit above. Hairlines and default round joins follow `DrawShape.getStroke`.
Custom dash expectations reuse the Rust presentation reader's
`source_lines_retain_preset_and_custom_dash_lengths` cases. Native tests also
cover direct overrides of malformed inherited properties, invalid/empty/oversize
patterns, unused invisible outlines, antialiasing bounds and exact Excel saves.


`compound-outlines.xlsx` derives from textbox01 with eighteen generated cases:
single, double, thick/thin, thin/thick and triple lines; round/square caps;
custom dots and preset dashes; bent and curved connectors; filled rectangles,
ellipses, gradients, transparency, theme inheritance, grouped lines and arrowheads.
DrawingML compound kinds follow Apache POI's `StrokeStyle.LineCompound` at the
pinned commit above. These are generated regression inputs, not original
Excel-rendered reference images. Native geometry tests verify transparent gaps,
cap/join geometry, dash seams, curve samples, degenerate paths and work limits.
The shared Rust compound renderer reuses the bounded dash traversal rules from
Poe Code's existing PDF stroke implementation.

`poi-gradient.pptx` is the unchanged Apache POI
`test-data/slideshow/minimal-gradient-fill-issue.pptx` at commit
`52401ba0d834014c098a60873f24022ee401df3f`, under Apache-2.0 (license and
notice in `office-package-rust/LICENSE.ApachePOI` and `NOTICE.ApachePOI`).
The regression inserts its six original gradient elements and original theme
into derived textbox01 worksheet packages. These cover duplicate stops at
0%, 50%, and 100%, alpha, and bottom-right circular presets with expanded tiles.
Additional generated cases cover stable sorting, percentage syntax, logical
bounds, all corner presets, invalid tiles, and non-point focus rectangles.
Circular focus calculation follows Microsoft's published DrawingML clarification:
https://learn.microsoft.com/en-us/answers/questions/2247174/how-is-attribute-filltorect-evaluated-for-a-gradie
