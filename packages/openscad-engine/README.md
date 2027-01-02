# OpenSCAD engine

Parse OpenSCAD source and build geometry without running a
native program or executing JavaScript from the input.

```ts
import { evaluateScad, parseScad, buildGeometry } from "@poe-platform/openscad-engine";

const source = `
  module peg(radius = 3) { cylinder(r = radius, h = 12); }
  for (x = [-10, 10]) translate([x, 0, 0]) peg();
`;
const statements = parseScad(source, { filename: "pegs.scad" });
const { scene, fonts, echoes, diagnostics } = await evaluateScad(source);
const geometry = await buildGeometry(scene, { fonts });
```

- Modules, functions, variables, expressions and child geometry syntax.
- List comprehensions, ranges, conditionals and C-style comprehension loops.
- Unicode identifiers normalized to NFC, with the Unicode identifier security
  profile; source locations and diagnostic callbacks.
- Explicit source-byte, syntax-node and parsing-depth limits, plus `AbortSignal`.
- Lexical function closures, dynamic special variables, tail calls, vector and
  matrix arithmetic, evaluated module children and module-stack queries through
  `parent_module()` and `$parent_modules`.
- Include/use libraries and JSON data loaded only through your supplied `readFile` callback.
- Customizer parameter metadata for building model controls: labels, groups,
  dropdowns, numeric ranges and typed initial values.
- Independent polygon and solid Boolean operations, primitives, affine
  transforms, resizing, polyhedra, convex hulls, linear extrusion and revolved
  profiles; offsets, planar hole filling, projection, cross sections and concave
  Minkowski sums; straight-skeleton and Voronoi roofs.
- STL, OFF, OBJ and SVG assets read through your supplied filesystem callback.
  Legacy `import_stl()`, `import_off()` and `import_dxf()` calls retain their explicit formats.
  SVG supports paths, curves, strokes, transforms, internal references and
  selection by ID or Inkscape layer, with OpenSCAD's closed-path fill rules.
- ASCII DXF drawings with lines, arcs, circles, ellipses, polylines, layers and
  transformed block instances, including origin, scale and centering controls;
  `dxf_dim()` measurements and `dxf_cross()` reference points for driving model dimensions.
  Older models can use `dxf_linear_extrude()`, `dxf_rotate_extrude()` and extrusion with `file=`.
- 3MF model packages with ZIP/ZIP64 containers, material colors, build items
  and nested component transforms; 3MF export retains model colors.
- Text outlines with bundled Liberation Sans, Serif and Mono fonts in regular,
  bold, italic and bold italic styles, kerning,
  horizontal and vertical writing directions, alignment, `textmetrics()` and
  `fontmetrics()`, and extrusion of curved letters and counters.
- Height-map surfaces from numeric grids and PNG images, including inversion,
  grayscale, palettes, 16-bit samples and interlaced images.
- PNG images with named and hexadecimal model colors, depth testing and configurable cameras.
- STL, OFF, OBJ, AMF, 3MF, VRML, POV-Ray, PDF, SVG and DXF export, plus an interactive single-file HTML
  viewer with orbit, zoom, projection controls and image download.
- Evaluated CSG source export without building meshes or opening geometry assets.
- Parsed AST source export that preserves declarations and unevaluated expressions.

Use `sphere(r=10, style="octa", $fn=32)` for an octahedral sphere with triangular
facets and vertices on all six axis extrema. The style divides each octahedron
edge into `ceil($fn/4)` angular segments, or uses `$fa` and `$fs` when `$fn` is
zero. It works with the same Boolean operations, rendering and exports as the
default latitude-ring sphere (`style="orig"`).

`parseScad` returns `Statement[]` and preserves include/use declarations for the
caller. It does not open files, evaluate expressions or create geometry.
The default limits are 16 MiB of UTF-8 source, one million syntax nodes and 256
nested parser calls. Set `maxSourceBytes`, `maxNodes` and `maxDepth` to lower
limits for untrusted input. Invalid syntax throws `ScadSyntaxError` with its
source location. Undefined string escapes are reported through `onDiagnostic`.

`exportAst(parseScad(source))` writes parsed syntax as SCAD source, preserving
numeric precision, expression precedence, declaration order and display modifiers.
It does not evaluate expressions or load libraries and assets. Include/use paths
remain references; save the result beside the original source to preserve relative
paths. Comments, including customizer annotations, are not part of the parsed AST.
Unlike native OpenSCAD's debug AST dump, this export retains duplicate declarations
and display modifiers instead of normalizing them away. Set `maxOutputBytes`,
`maxOperations` and `signal` to bound output or cancel serialization.

Set `csgLimit` on `buildGeometry` to bound the number of Boolean operations in
expanded preview products. It applies to ordinary and Thrown Together previews;
solid exports ignore it. Exceeding it reports warnings and omits the affected
preview tree. Background and highlighted trees are checked separately.
The independent engine expands products directly, so exact low cutoffs can
differ from native OpenSCAD's repeated rewrite passes. Geometry and operation
budgets remain enforced independently of this preview setting.

`evaluateScad` returns the evaluated scene, echo messages and diagnostics.
Set `checkParameters: false` to suppress warnings about undeclared named or
excess positional arguments to user functions and modules. Duplicate arguments
and builtin validation still produce diagnostics.
Set `checkParameterRanges: true` to also report nonpositive primitive dimensions,
invalid radii and singular scale values during evaluation. These optional
warnings leave geometry unchanged and are disabled by default.
Curved primitives, extrusions and imports always warn about negative `$fn` or
`$fa`/`$fs` below `0.01`. Their scene parameters are clamped; child modules and
echoes retain the original dynamic values. Text and offsets clamp silently.
Pass `time` to set the initial animation variable `$t` for a frame (default zero).
Source assignments, SDK `defines` and command-line `definitions` can override it.
Scene nodes contain operation names, evaluated parameters and child nodes;
they are not tessellated meshes yet. Ordinary variables keep OpenSCAD's scope
and assignment rules; `defines` supplies explicit top-level values. To load
libraries, supply `filename`, `readFile: (path) => Promise<Uint8Array>` and,
optionally, `libraryPaths`. File loading never falls back to the host filesystem.

Use `settings = import("settings.json"); cube(settings.size);` to drive model
dimensions from JSON objects, arrays and scalar values. JSON `null` becomes
`undef`. Data paths resolve beside the calling SCAD source and use the same
`readFile`, source-byte and file-count limits as libraries. Pass `type="json"`
to read JSON from a filename with a different extension. Missing or malformed
data produces a warning and `undef`; filesystem errors and cancellation propagate.

`dxf_dim()` reads named linear, aligned, angular, radius, diameter and ordinate
dimensions. `dxf_cross()` returns the intersection of the first two lines on the
selected layer. Both resolve drawing filenames beside the calling SCAD source,
support `layer`, `origin` and `scale`, and use your `readFile` callback. Repeated
measurements reuse the drawing; reads share the source-byte and file-count limits
with includes and fonts. Unused conditional branches do not read drawings.

Evaluation defaults to ten million steps, 128 nested non-tail calls, one million
generated values, 100,000 scene nodes and 16 MiB of diagnostic/echo output.
`maxSteps`, `maxCallDepth`, `maxValues`, `maxSceneNodes` and `maxOutputBytes` let
you bound those resources. Source loading shares the source-byte budget and
allows at most 1,024 files and 64 include levels. Evaluation yields periodically
and cancellation preserves the supplied signal's reason, including during file
loading. Unknown functions and modules produce diagnostics; this is not yet a
claim of complete OpenSCAD compatibility.

Pass `preview: true` to `buildGeometry` to retain `#` highlights and `%`
background objects for PNG and HTML. The returned `preview` layers preserve
transforms and colors while keeping background objects out of Boolean operands.
Both renderers draw 2D previews as a centered one-unit-thick slab, matching
OpenSCAD's preview display. Modifiers inside extrusion, hull and `render()`
operations are evaluated before the outer preview is drawn. Geometry exports,
volume and bounds inspection continue to use the underlying model.
`highlightColor` and `backgroundObjectColor` customize the preview materials in
PNG and HTML; explicit object colors override the background material.

Use `buildGeometry(scene, { preview: "throwntogether" })` to inspect complete
Boolean operands, with cutters in the cut color and reversed faces in magenta.
This returns `PreviewGeometry`, accepted by `renderImage` and `exportHtml`,
separately from the meshes and regions accepted by model exporters. It normalizes
Boolean products and removes disjoint operands without cutting their surfaces;
`render()`, extrusion and other geometry-producing nodes still evaluate their
contents. Normalization, operands and preview layers share the geometry budgets.

`buildGeometry(scene)` returns an indexed polygon mesh (`dimension: 3`) or a
region with polygon contours (`dimension: 2`). The returned geometry retains its
construction precision as serializable data, so it can be sent to a worker with
`structuredClone()` or saved as JSON before rendering or exporting. It accepts `signal`,
`maxVertices`, `maxFaces` and `maxOperations`; the default cumulative limits are
two million vertices, one million faces and twenty million operations,
including intermediate geometry and face copies needed by reflections or
changes to boundary precision. Extrusions with different X and Y scales
automatically subdivide their nonplanar sides using `$fn` or `$fs`; an explicit
`slices` value takes precedence. Fine tessellation of large models can require
higher geometry limits supplied by the caller. Unsupported modeling operations
throw an explicit error. `meshBounds` and `meshVolume` inspect a generated solid.
`await summarizeGeometry(geometry)` returns dimensions, bounds and contour or
mesh counts using the same geometry limits and cancellation contract. Mesh
counts describe the independent engine's actual faces and vertices; `convex`
for a solid is its construction hint, not a separate convexity proof. Empty
geometry has no bounding box, and preview layers do not enter the summary.
`onDiagnostic` receives source-located geometry warnings and errors. A revolution
whose profile crosses the rotation axis reports an error and contributes empty
geometry, preserving the remaining model. Solid Boolean operations repair
inconsistent face winding in closed meshes, preserving enclosed cavities.
An open boundary contributes empty geometry when used as a Boolean operand
and reports an error through `onDiagnostic`. Standalone open-surface exports
and hulls of their referenced points remain available.
Standalone mesh exports keep the supplied winding. A polygon without a
points vector contributes empty geometry, so missing glyphs in older libraries
do not discard the surrounding model.
Hulls use the points referenced by polyhedron faces, including through groups,
colors and affine transforms. They can consume a nonplanar face as a point set
without triangulating it; unused vertices do not enter the hull.
Linear extrusion accepts both `height` and `h`; a defined `height` takes
precedence and reports a warning when both are supplied, matching current
OpenSCAD. With neither value defined, an explicit extrusion vector supplies
the height through its length.
`fill()` removes holes from 2D regions while preserving separate outer shapes;
it leaves 3D geometry unchanged, matching OpenSCAD. Legacy `assign()` bindings
remain supported for older models, including files that newer native OpenSCAD
versions no longer evaluate. Partial transform vectors and matrices use the
native defaults for omitted or nonnumeric entries.
Text selects supplied TrueType, CFF 1 or CFF2 OpenType fonts by family and `:style=...`,
then the bundled Liberation families and styles. Liberation Sans Regular is the
fallback for unavailable families. Arial, Times New Roman and Courier New use
the corresponding Liberation Sans, Serif and Mono faces when the requested
family is unavailable, preserving the style.
Times, Helvetica and Courier select supplied Nimbus Roman, Nimbus Sans and
Nimbus Mono PS fonts. When those substitutes are unavailable, the corresponding
bundled Liberation family follows other available names in the pattern.
The older Nimbus Roman No9 L, Nimbus Sans L and Nimbus Mono L names use the
same substitutes.
Consolas and Mono select Liberation Mono; Georgia selects Liberation Serif.
Unavailable serif families such as Cambria, Garamond and NanumMyeongjo fall back
to Liberation Serif; Andale Mono and DejaVu Sans Mono fall back to Liberation
Mono. Generic fallbacks follow available names in a comma-separated family list:
`Georgia,Liberation Mono` selects Liberation Mono. Explicit aliases such as
`Arial,Liberation Mono` select Liberation Sans in their original list position.
Bitstream Vera Sans selects supplied DejaVu Sans. Arial Narrow selects supplied
Liberation Sans Narrow, and Century selects C059. Without those supplied
substitutes, these three names fall back to Liberation Sans after other
available names and known generic classifications in the pattern.
An explicitly supplied font with the requested family name takes precedence.
Supplying Liberation Sans also replaces the default face for omitted or
unavailable font families, in both text metrics and rendered text.
Supplied fonts can be selected by their typographic or legacy family name.
Font patterns accept `:bold`, `:italic`, `:weight=...` and `:slant=...` as well
as `:style=...`. Generic sans-serif, serif and monospace families select their
bundled Liberation counterparts. Unavailable families retain the requested
style when falling back to Liberation Sans.
Comma-separated family and style lists select the first available entry, such as
`font="Missing Family,Liberation Serif:style=Missing,Bold"`.
An unescaped hyphen starts a font-pattern size suffix, so
`font="LiberationMono-Bold"` selects Liberation Mono Regular. Use
`font="Liberation Mono:style=Bold"` to select the bold face. Pattern sizes do
not override `text(size=...)`; backslashes escape family-name punctuation.
`evaluateScad` returns a `fonts` map for font-file `use` declarations; pass it to
`buildGeometry(scene, { fonts })`.
You can also provide your own map of font filenames to bytes. Font loading
uses the same explicit filesystem callback and source limits as libraries;
supplied fonts also count toward geometry's asset limits. OpenType glyph
substitution supports single, multiple, alternate and
ligature lookups, contextual and chained contextual rules, reverse chaining,
extension tables and GDEF mark filtering, shared with `textmetrics()`.
Text supports mark-to-base, mark-to-ligature and mark-to-mark
anchors, including accents on individual ligature components and stacked marks.
Right-to-left text keeps combining marks with their base when reversing clusters.
Vertical text applies mark anchors using its vertical glyph origins and advances.
Arabic text selects joining forms, required ligatures and contextual substitutions,
respects join controls, and places vowel marks after shadda. Cursive anchors
connect adjacent letters, including chained baselines and interleaved marks.
Hebrew text orders vowel points, dagesh and shin/sin dots for composition and
positioning, with kerning applied in the script's reading direction.
Thai and Lao text decompose Sara Am and order vowel and tone marks before font
substitution, including vertical and reversed writing directions.
Devanagari text reorders vowel signs and reph, selects conjuncts and half forms
from the supplied font, respects join controls, and positions Vedic marks.
Bengali and Assamese text split two-part vowels, place pre-base vowels and reph,
select conjuncts and initial vowel forms, and respect join controls.
Gujarati text places pre-base vowels and reph, selects conjuncts and half forms,
and positions vowel signs with the supplied font's anchors.
Gurmukhi text places pre-base vowels, below-base and post-base consonants,
half forms, addak and tippi, including join controls and broken syllables.
Tamil text splits two-part vowels, orders vowel signs around their base,
and selects conjuncts, including join controls and broken syllables.
Telugu text places vowels around subscript consonants, splits the AI vowel,
selects conjuncts and explicit reph, and retains the font's mark advances.
Kannada text splits multi-part vowels, places subscripts and reph, and handles
join controls while retaining the font's mark advances.
Odia text splits multi-part vowels, positions reph above the main consonant,
and places vowel signs around subscript and post-base consonants.
Metrics and outlines share these rules in horizontal and vertical text.
Canonical normalization uses the selected font’s available glyphs, retaining
separate letters and accents when a precomposed glyph is unavailable.
The `script` and `language` parameters select font layout tables in both metrics
and geometry. When `script` is omitted, a single script shared by the text
determines the selection; mixed scripts use the font’s default layout tables.
Language subtags fall back to their base language.
TrueType and CFF2 variable fonts support named instances such as `Roboto:style=Condensed Bold`,
including varied outlines, horizontal and vertical advances, line metrics, kerning
and mark anchors. Weight, width and
slant patterns also select named instances, for example `Roboto:weight=light:width=condensed`.
An available explicit `:style=...` takes precedence over these attributes; weight,
width and slant resolve faces that share a style name. Legacy CFF composite
outlines are also supported. Arbitrary axis settings and other complex-script
shaping are not supported yet. OpenType
kerning supports single adjustments, explicit pairs, class pairs, contextual
and chained contextual lookups, extensions and GDEF mark filtering; placement
and advance adjustments are shared with `textmetrics()`. The bundled fonts are distributed
under the SIL Open Font License in `OFL.txt`.
TrueType outlines and ink metrics target released OpenSCAD 2021.01 and
2026.11-RC1: FreeType 2.13.2, interpreter version 40, `FT_LOAD_DEFAULT`,
and `FT_Set_Char_Size(0, 100000, 100, 100)`. A small embedded WebAssembly
module applies font hinting, including automatic hinting for fonts without
TrueType hint programs, before curve tessellation; CFF
outlines and shaping advances retain their separate implementations.
Newer upstream OpenSCAD source beginning with `11043c2` disables hinting
and is outside this outline compatibility target. This does not imply that
all text shaping behavior agrees between the two released native versions.
The module has no host I/O imports, caps its memory at 64 MiB, and charges
font instructions and output points to the existing operation and allocation
budgets. `npm run generate:truetype` regenerates it from checksum-pinned
sources on Linux x86_64. Portions of this software are copyright © 2023
The FreeType Project (www.freetype.org). All rights reserved. FreeType and
WASI libc notices are in `FREETYPE-LICENSE.txt` and `WASI-LICENSE.txt`.
For `import()` and `surface()`, pass `readFile` to `buildGeometry`.
AMF import supports plain XML and ZIP-compressed files using OpenSCAD 2021.01
semantics: all mesh objects and volumes, unchanged numeric coordinates, and no
material colors or constellation transforms. A ZIP member matching the input
basename is selected, falling back to the sole member. Ambiguous archives and
invalid triangle indices are rejected. AMF was removed from OpenSCAD 2026.11-RC1.
3MF import supports core meshes, components and face colors. Color-group vertex
colors are averaged into one face color, matching OpenSCAD; base materials use
the first property index. Texture, composite and multi-property groups retain
their geometry without applying those materials, matching OpenSCAD. Build items
and components can reference other model parts in the same archive through the
3MF production extension. Object and material IDs remain local to their part.
References must stay inside the archive and have an internal package relationship;
nested components share the geometry limits.
Like OpenSCAD, it preserves numeric coordinates even when the package specifies
a different unit. Decompressed package parts count toward the asset-byte limit.
Relative asset paths resolve from the SCAD file that contains the import or
surface call. Library search paths apply to `include` and `use` declarations;
they do not redirect missing geometry assets.
Missing imports and height maps contribute empty geometry and a source-located
diagnostic; throw from `onDiagnostic` to reject models with missing assets.
Asset loading defaults to 64 MiB total and 1,024 distinct files; configure
`maxAssetBytes` and `maxAssetFiles` to lower these limits. Repeated imports share
the loaded bytes. Cancellation also interrupts pending asset reads.

`exportCsg(scene)` returns SCAD-compatible CSG source with evaluated parameters,
transforms, Boolean operations and display modifiers. It retains numeric precision
and escapes strings for source syntax. Asset filenames and font names remain
references; keep the corresponding files and fonts available when opening the
result. For named sources, pass the same `filename` used by `evaluateScad` to
`exportCsg(scene, { filename })`: relative `import` and `surface` references from
libraries are rewritten relative to the main source directory, without reading
assets. Save the CSG beside the main source to preserve those references; moving
it to another directory changes relative asset resolution, as in native OpenSCAD.
Function-valued geometry parameters cannot be serialized. Use
`maxOutputBytes`, `maxOperations` and `signal` to bound or cancel the export.

`extractParameters(source, { filename: "bracket.scad" })` returns OpenSCAD's
parameter schema as a JavaScript object, ready to serialize as JSON or use in
your own controls. It reads literal assignments and customizer annotations
without evaluating geometry or loading includes and assets. Hidden groups and
assignments after the first model block are omitted. `values` supplies typed
saved values while retaining labels and bounds; numeric values are clamped and
dropdowns retain their declared choices. `title` overrides the filename-derived
title. `defines` supplies SDK declarations without inheriting source annotations;
`definitions` appends source overrides and takes precedence over `defines`.
The parser's source, node and nesting limits also apply; annotation entries use
the node limit, and `signal` cancels extraction.

VRML (`format: "wrl"`) exports triangulated solids with face colors. Like native
OpenSCAD, it omits transparency and uses the Cornfield default material for
uncolored faces. Planar models require SVG or DXF instead.

POV-Ray (`format: "pov"`) creates a standalone POV-Ray 3.7 scene with polygon
geometry, face colors, transparency, lights and a fitted camera. It needs no
external include files. Pass `camera` to preserve a view shared with PNG or HTML,
including perspective, field of view and camera roll. The scene uses independent
lighting; its shading differs from native OpenSCAD's POV-Ray export.

PDF (`format: "pdf"`) prints planar geometry at true millimeter scale on A4
paper. Oversized drawings are clipped by the page, preserving printed dimensions.
Use `pdf.paperSize` and `pdf.orientation` for other paper sizes and orientation.
The `pdf` options also select fill and stroke colors, line width, a grid, rulers,
a filename label and Unicode document metadata. Rulers use fixed ten-millimeter
ticks; `gridSize` changes the grid spacing. Defaults match native OpenSCAD's
black 0.35 mm outlines and calibration rulers. The PDF contains vector paths
and needs no external fonts or assets. Non-ASCII filename labels use the bundled
font's outlines and supported glyphs. `PdfOptions` describes all settings.

SVG exports default to black 0.35 mm outlines with no fill, matching native
OpenSCAD. The canvas encloses the geometry and stroke in whole millimeters.
Use `svg.fill`, `svg.fillColor`, `svg.stroke`, `svg.strokeColor` and
`svg.strokeWidth` to select drawing styles. Colors accept CSS names and hex
colors; external paint-server references are not supported.

Render or share the same geometry without installing a native renderer:

```ts
import { renderImage, encodePng, exportGeometry, exportHtml }
  from "@poe-platform/openscad-engine";

if (geometry) {
  const png = encodePng(await renderImage(geometry, { width: 1200, height: 900 }));
  const model = await exportGeometry(geometry, { format: "stl" });
  const html = await exportHtml(geometry, { title: "Mounting pegs" });
  // Save the returned bytes or HTML using your application's filesystem.
}
```

The HTML file contains compressed model data, styles and viewer code. Open it offline in a
browser with WebGL; no server or external assets are needed. The viewer recovers
after a graphics reset without reopening the file. Image rendering uses a
software renderer and works without a browser. Solid shading follows
the camera with two opposing lights, matching native OpenSCAD. Planar output
uses unshaded colors by default; `lighting: true` enables preview-style
shading for planar geometry, and `lighting: false` disables shading for solids. `camera` accepts `eye`,
`target`, optional `up`, `projection`, `fieldOfView`, and orthographic `height`.
Pass the same `camera` to `exportHtml` to retain the image's viewpoint in the
offline viewer. Reset view restores that camera, including its projection.
Set `contourColor` to draw two-pixel outer and hole outlines on 2D regions
in both PNG and HTML, independently of face lighting.
Set `edges: true` to show visible mesh edges in PNG and HTML. Preview geometry
shows facet boundaries; rendered solids also show their triangulation. Edges
use a lighter version of each face's material. Triangle layouts reflect the
independent engine's mesh and can differ from native OpenSCAD's triangulation.
Set `axes: true` in PNG or HTML options to show world coordinate axes and a
corner orientation indicator. Add `scales: true` to show coordinate ticks and
numeric labels that adapt to zoom. Scale marks require axes to be enabled.
Negative axes are dashed; model surfaces hide
axes behind them. The guides follow camera movement and remain available for
empty models. Set `axesColor` to an RGBA color for the axes and their labels;
the corner indicator retains its red, green and blue directions.
PNG and HTML accept RGBA `color` for uncolored faces and `background`, which
can be transparent. Set `backgroundBottom` to blend vertically from the top
background to a second color; both renderers interpolate at pixel centers.
The PNG renderer composites translucent surfaces in depth order at each pixel.
Retained transparency samples count against `maxVertices`, and sorting counts
against `maxOperations`.
HTML export splits translucent surfaces into a spatial tree so their drawing
order remains correct when you orbit or change projection. The extra geometry
uses the same vertex, face and operation limits as other geometry work.
`cutColor` selects a separate fallback for surfaces created by subtraction.
Explicit model colors take precedence over both fallback colors. `maxPixels` defaults to 16,777,216;
model and HTML exports accept `maxOutputBytes` (128 MiB by default), as does
the second argument to `encodePng`. All asynchronous operations accept `signal`.
