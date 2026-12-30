# Independent OpenSCAD engine and Safe Bash command

Implement the OpenSCAD language independently under the repository license. Do
not incorporate OpenSCAD implementation code or its GPL WebAssembly builds.
Build the geometry/modeling engine from scratch as requested in the follow-up;
do not delegate modeling operations to Manifold. Native OpenSCAD is an external
comparison tool only.

## Architecture

`SCAD source → syntax tree → evaluated geometry scene → mesh / 2D regions → exports`

The reusable engine owns parsing, language semantics, geometry, rendering and
serialization. The separate `safe-bash-command-openscad` package adapts shell
arguments, byte streams and the supplied filesystem to that public API. Safe
Bash itself contains only its established thin adapter and published pin.

Keep syntax, evaluation, geometry and formats in distinct modules with direct
data contracts. Includes/imports receive explicit filesystem capabilities;
evaluation never executes JavaScript from source or accesses the host filesystem.
Limits cover source bytes, syntax nesting, evaluation work, generated geometry,
image pixels and output bytes. Cancellation must preserve the caller's reason.

## Delivery sequence

1. Lexer/parser with locations and bounded parsing; failing tests before code.
2. Values, scopes, functions/modules, control flow, comprehensions and builtins.
3. Primitives, transforms, CSG, 2D operations, extrusion, hull, projection,
   imported geometry, text and other OpenSCAD geometry operations.
4. Model export, camera-aware image rendering and a self-contained interactive
   HTML viewer sharing the SDK's evaluated geometry.
5. Safe Bash command, filesystem integration, supported CLI options, package
   build/publication and consumer integration.
6. Download at least 1,000 distinct SCAD files with their include/import assets.
   Compare each against native OpenSCAD; preserve individual failures rather
   than counting parse-only runs, empty libraries or expected failures as
   successful geometry renders. Compare evaluated values/diagnostics and
   geometry as applicable, and render paired views of geometry cases.
7. Resolve compatibility differences, review visual output, verify package
   installation and runtime ownership, push atomic changes to main, monitor
   CI and publication, then verify the published Safe Bash artifact.

## On-demand verification

Downloaded corpora and native reference tools live in `out/openscad-investigation`.
Current sources: openscad/openscad regression files, BelfrySCAD/BOSL2 and
nophead/NopSCADlib. Record revisions and actual file counts before qualification;
expand with standalone model collections for useful rendering coverage.
Execute the comparison manually in bounded batches; keep compact recorded
fixtures in unit tests. Do not run native reference tools in CI. Inspect paired
image output and the HTML viewer in a browser, including offline operation.
Purge downloaded/generated evidence after extracting the useful final results.
