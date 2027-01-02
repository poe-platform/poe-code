# OpenSCAD for Safe Bash

Build parametric models from SCAD files, render PNG images, and share an
interactive model as a single HTML file. Everything runs in JavaScript using
an independent modeling engine and your shell's virtual filesystem.

```sh
openscad mount.scad -D 'diameter=24' -o mount.stl
openscad mount.scad -o compact.stl --export-format=binstl
openscad mount.scad -p sizes.json -P Large -o large.stl
openscad mount.scad -o mount.png --imgsize=1200,900
openscad mount.scad -o mount.html --colorscheme=ClearSky
openscad mount.scad -o mount.html --title 'Mounting bracket'
openscad mount.scad -o mount.csg
openscad mount.scad -o mount.wrl
openscad mount.scad -o mount.pov --camera=30,-40,25,0,0,0
openscad mount.scad -o mount.param
openscad mount.scad -o mount.ast
openscad motion.scad -o frame.png --animate 30
openscad profile.scad -o profile.svg
openscad profile.scad -o profile.pdf -O export-pdf/paper-size=letter
```

- SCAD modules, functions, includes, parameters and JSON data imports.
- Solid and planar Boolean operations, transforms, extrusion, hulls and offsets.
- Text with TrueType and CFF OpenType fonts, kerning, Latin ligatures, Arabic and Devanagari shaping, combining marks and
  script/language selection;
  bundled Liberation Sans, Serif and Mono in regular, bold, italic and bold italic styles.
- Height maps, STL/OFF/OBJ and SVG/DXF imports.
- DXF dimensions and line intersections through `dxf_dim()` and `dxf_cross()`.
- 3MF import and export with model colors and component transforms.
- Legacy AMF import from plain XML or ZIP-compressed files, matching OpenSCAD 2021.01 mesh semantics.
- STL, OFF, OBJ, AMF, 3MF, VRML, POV-Ray, PDF, SVG and DXF model exports, plus PNG and HTML.
- Customizer parameter schemas as JSON for labels, groups, ranges and dropdowns.
- Multiple `-o` outputs share one model evaluation per preview/render mode.
- Evaluated CSG source export without tessellating the model or opening its geometry assets.
- Configurable input, output, geometry, evaluation and image limits; cancellation.

STL output defaults to ASCII, matching native OpenSCAD. Use
`--export-format=binstl` for binary STL, or `--export-format=asciistl` to select
ASCII explicitly. The format option also applies when writing to stdout.

Drive dimensions from a JSON file with SCAD expressions such as
`settings = import("settings.json"); cube(settings.size);`. The data file lives
in the shell's virtual filesystem and resolves beside the calling SCAD source.
JSON arrays, objects and scalar values are supported; `null` becomes `undef`.
Data files also appear in dependency output produced by `-d`.

Use `--colorscheme NAME`, or the SDK's `colorScheme`, to select PNG and HTML
colors. Available names are Cornfield, Metallic, Sunset, Starnight, BeforeDawn,
Nature, Daylight Gem, Nocturnal Gem, DeepOcean, Solarized, Tomorrow, Tomorrow
Night, ClearSky, Nord Dark, Nord Light and Monotone. Quote names containing
spaces. CLI selection overrides the SDK. ClearSky includes its vertical sky
gradient. Presets select separate preview, solid, planar and subtraction-surface colors; explicit
model colors are retained. Solid lighting follows the camera with two opposing lights, matching native
OpenSCAD. Preview images show `#` highlights and `%` background objects, including
background-only models. Geometry
exports retain their model colors. Omitting a scheme selects Cornfield for both PNG and HTML.

`--render` draws planar outer boundaries and holes using the selected color
scheme in both PNG and HTML. Preview images retain their shaded faces.
Use `--view=edges`, or the SDK's `edges: true`, to show visible mesh edges.
`--view=crosshairs` is accepted but leaves exported images unchanged, as in native OpenSCAD.
Preview mode shows facet boundaries; `--render` also shows the independent
engine's triangulation, which can differ from native OpenSCAD's triangle layout.
Use `--view=axes`, or the SDK's `axes: true`, to show world coordinate axes and
a corner orientation indicator. Negative axes are dashed, and solid surfaces
hide axes behind them. Add scale ticks and numeric labels with
`--view=axes,scales`, or `axes: true, scales: true` in the SDK. Combine all three
with `--view=axes,scales,edges`. Scales alone do not enable axes.
An explicit `--view` replaces SDK view settings; `--view=none` or `--view=`
disables them. These settings apply to PNG and HTML, including empty images.

The HTML viewer includes its model and works offline in a browser with WebGL.
It recovers after a graphics reset without reopening the file.
Drag to orbit, scroll to zoom, reset the view or save a PNG image.
PNG and HTML share `--camera` and `--projection`; the SDK's `camera` also accepts
an up vector, field of view and orthographic height. Explicit `--camera` replaces
the SDK camera, while `--projection` overrides only its projection. Reset view
restores the saved camera and projection.
`--viewall` fits the model while retaining the camera direction and target;
add `--autocenter` to move the target to the model's center. As in OpenSCAD,
`--autocenter` alone leaves an explicit camera unchanged. The SDK exposes
the same controls as `viewAll` and `autoCenter`. Without an explicit camera,
PNG and POV exports use native perspective framing with a 22.5° field of view;
the default HTML viewer fits
responsively to its viewport. Fitting uses the camera's field of view and
does not change with image aspect ratio, matching native OpenSCAD.

Register the command through the standard Safe Bash plugin interface:

```ts
import { openScadCommands } from "@poe-platform/safe-bash/commands/openscad";

const plugin = openScadCommands({
  defines: { diameter: 24 },
  libraryPaths: ["/libraries"],
  limits: { maxInputBytes: 8 * 1024 * 1024, maxPixels: 4_000_000 },
});
// Install plugin in your VirtualShell, or register createOpenScadCommand().
```

`createOpenScadCommand`, `createOpenScadCommands`, `openScadCommands`,
`OpenScadCommandsOptions` and `OpenScadLimits` are public exports. CLI `-D`
assignments override the plugin's `defines`. `OPENSCADPATH` adds library search
paths for `include` and `use` within the virtual filesystem. Geometry assets
resolve from the SCAD file that imports them. Use `-d model.d` to export dependencies,
`--hardwarnings` to reject evaluation and geometry warnings, and `--help` for camera and
output options. Missing assets, invalid asset filenames and incompatible extrusion children
report diagnostics while the remaining model renders; `--hardwarnings` rejects
these incomplete models.
Use `--animate N`, or the SDK's `animationFrames`, to render N frames with initial
`$t` values `0/N` through `(N-1)/N`. Files are numbered from `frame00000.png`;
model formats and standalone HTML use the same numbering. Echo output combines
all frames in its original filename. Zero disables animation, and CLI selection
overrides the SDK setting. Animated output requires filenames rather than stdout.
Source assignments and explicit definitions can override `$t`. Input files and
stdin are read once; all frames share the input and output byte budgets. The
selected frame count multiplied by the number of outputs must fit `maxFiles`.
Use `--animate-sharding I/N`, or the SDK's `animationSharding: "I/N"`, to
produce shard I of N. Shards start at 1. Each gets frames from
`floor(frames*(I-1)/N)` up to, but excluding, `floor(frames*I/N)`, retaining
the original frame numbers and `$t` values. For 10 frames, shard `2/3` writes
frames 3, 4 and 5. Empty shards do not evaluate the source or create outputs.
CLI sharding overrides the SDK selection; disabled animation ignores valid
sharding. Each run replaces its echo file and combines only its selected frames,
so use separate echo and dependency filenames for separate shards.

Use `-p FILE -P SET`, or the SDK's `parameterFile` and `parameterSet`, to load
saved OpenSCAD customizer presets from the virtual filesystem. A preset file
contains `{"parameterSets":{"Large":{"diameter":"24"}}}`. Eligible literal
assignments before the first model block retain their source types, slider
bounds and dropdown choices. Valid saved values take precedence over `-D`;
expressions in saved values are not executed. Missing sets leave model defaults
unchanged. Parameter files share the input byte and file limits and appear in
dependency output.
A `-` input reads stdin; `-o -` writes stdout and requires
`--export-format`.

POV-Ray output (`.pov`) is a standalone scene with geometry, materials, lights
and a fitted camera, requiring no external include files. PNG, HTML and POV-Ray
share `--camera`, `--projection` and the SDK's `camera` option. An explicit CLI
camera replaces the SDK camera; a CLI projection alone retains its pose.

PNG, HTML, echo, CSG and parameter exports default `$preview` to `true`. `--render` selects `false`, and `--preview` selects `true`; preview
wins when both flags are supplied. The SDK exposes `preview`; CLI flags
override it. Planar previews use shaded faces, while rendered planar images
use unshaded colors. Explicit `--render=VALUE` forms also select rendering,
including `--render=false`, matching native OpenSCAD's presence-based switch.
Use `--preview=throwntogether` or SDK `preview: "throwntogether"` to inspect
complete Boolean operands in PNG or HTML. Cutters use the palette's cut color,
explicit object colors take precedence, and reversed faces appear magenta.
Highlights, backgrounds, transformed planar slabs and `render()` blocks are
retained. The command normalizes the debug view within the geometry budgets;
solid outputs in the same invocation still export the evaluated model.
Source assignments and plugin `defines`
override the mode default, and `-D` assignments take precedence over both.
When echo and solid outputs are combined, each keeps its own evaluation mode.
For example, `echo($preview); cube($preview ? 2 : 3);` exported to both `.echo`
and `.off` produces `ECHO: true` and a cube with side length 3, in either output
order. Input reads and the output byte budget are shared across modes; each
evaluation and geometry build applies the configured resource limits.

Parameter output contains a `title` and optional `parameters` array, matching
OpenSCAD's customizer JSON schema. Saved presets update initial values while
retaining control labels and bounds. `--title` overrides the source filename's
title. Parameter export evaluates the source for echoes and diagnostics but
does not build meshes or load geometry assets. When exporting only parameters,
a model assertion still allows metadata to be exported; resource limits and
cancellation remain enforced.

AST output preserves parsed declarations, expressions, numeric precision and
display modifiers without evaluating the model or opening its libraries and
geometry assets. It includes CLI, SDK and saved-preset overrides; SDK function
values cannot be serialized. Include/use paths remain references, so save the
output beside the source. Comments and customizer annotations are omitted.
The output preserves declaration order and modifiers, unlike native OpenSCAD's
normalized debug AST dump. It uses the same input, syntax and output limits.

CSG output contains evaluated parameters, transforms and Boolean operations in
SCAD-compatible source syntax. It preserves references to asset filenames and
font names, so keep those resources available when opening it. Empty scenes can
be exported. Function-valued geometry parameters cannot be serialized.

Use repeated `--summary=geometry --summary=bounding-box` flags with
`--summary-file=model.json` to save model dimensions and mesh or contour counts.
Other categories are `time`, `camera`, `cache` and `all`; `--summary-file=-`
writes JSON to stdout. Without a summary filename, requested information goes
to stderr; `--quiet` suppresses that text but retains requested JSON files.
The SDK exposes `summary: ["geometry", "bounding-box"]` and `summaryFile`;
explicit CLI values replace those defaults. Summaries share output byte and
file limits. Repeated exports and animation replace the summary file, leaving
the last model or frame; stdout receives one JSON value per geometry export.
Textual AST, CSG, echo and parameter exports do not produce summaries.

Mesh counts describe this engine's geometry, and `cache.input_files` reports
the actual input-file cache rather than native CGAL caches. Timing uses integer
milliseconds. Geometry statistics are omitted for preview images and viewers;
use `--render` for those statistics. Camera summaries retain the fitted PNG or
POV-Ray viewpoint; HTML reports a camera when one was explicitly configured.
Its automatic interactive viewer pose has no native CLI camera summary.
Unrecognized summary categories are ignored, matching native OpenSCAD; an
empty selection writes JSON `null`. `bounding-box` adds bounds to `geometry`.

PDF exports planar geometry at true millimeter scale, with configurable paper,
orientation, outlines, fills, grids, rulers and document metadata. Oversized
drawings are clipped to the page. Use `--help-export` to list the
`-O export-pdf/KEY=VALUE` settings. The SDK exposes the same settings through
`pdf`; explicit CLI settings override them. Ruler ticks stay ten millimeters
apart regardless of grid spacing.

SVG exports planar geometry with black outlines by default. Control fills,
colors and line widths using `-O export-svg/KEY=VALUE` or the SDK's `svg` option;
explicit CLI settings override SDK values. Bounds include the stroke and round
outward to whole millimeters. Colors accept CSS names and hex values; external
paint-server URLs are not supported. Use `--help-export` for all settings.

Solid exports (STL, OFF, OBJ, AMF, 3MF, VRML, POV-Ray, PDF, SVG and DXF) ignore `--preview` and
`--render`, including when combined with echo or image output. They evaluate
with `$preview=false` unless the source, plugin `defines`, or `-D` overrides it.

This is an independent engine, with compatibility still being expanded.
Models can use `sphere(r=10, style="octa", $fn=32)` for octahedral subdivision,
including Boolean operations, PNG rendering and standalone HTML export.
Text supports contextual glyph substitution and contextual kerning.
Font patterns support family lists and size suffixes. An unescaped hyphen starts the size
suffix: `LiberationMono-Bold` selects Regular; `Liberation Mono:style=Bold`
selects Bold. Model dimensions still come from `text(size=...)`.
TrueType and CFF2 variable fonts support named instances, including
`Roboto:style=Condensed Bold` and `Roboto:weight=light:width=condensed`, with
varied outlines, horizontal and vertical advances, line metrics and positioning. Horizontal and vertical text support combining-mark anchors; horizontal
ligatures retain accents on their individual components. Unicode normalization
uses the selected font’s available glyphs. Hebrew vowel points and kerning follow
the script's reading order. Thai and Lao vowel and tone marks are positioned
before font substitutions. Tamil text supports split vowels, consonant conjuncts and
syllable ordering in horizontal and vertical text. Some complex-script shaping, arbitrary font axis settings,
3MF textures and some newer
OpenSCAD language features are not supported yet. It does not launch a native
OpenSCAD process or load OpenSCAD's WebAssembly runtime.

Use `--check-parameters=false` or the SDK option `checkParameters: false` to
suppress undeclared and excess argument warnings for user functions and modules.
Duplicate arguments and builtin validation still report warnings, including
when `--hardwarnings` is enabled.

Use `--csglimit COUNT` or the SDK option `csgLimit` to bound expanded preview
operations (default 100000). An over-limit preview reports warnings and omits
the affected tree; `--hardwarnings` stops the command. Solid exports and
`--render` ignore this preview limit. Direct product expansion can have lower
cutoffs than native OpenSCAD's repeated rewrite passes. CLI negative values
effectively remove this preview limit; the engine's hard resource budgets still
apply. SDK limits must be nonnegative safe integers.

Enable `--check-parameter-ranges=true` or SDK `checkParameterRanges: true` to
report nonpositive primitive dimensions, invalid radii and singular scale
values. These opt-in warnings leave the model unchanged, respect `--quiet`,
and stop exports when combined with `--hardwarnings`.
Warnings for negative `$fn` and `$fa`/`$fs` below `0.01` are always enabled on
curved primitives, extrusions and imports. They also respect `--quiet` and
`--hardwarnings`; scene quality is clamped while child scopes retain the input.
