# OpenSCAD engine

Parse OpenSCAD source and evaluate it into a geometry scene without running a
native program or executing JavaScript from the input.

```ts
import { evaluateScad, parseScad } from "@poe-platform/openscad-engine";

const source = `
  module peg(radius = 3) { cylinder(r = radius, h = 12); }
  for (x = [-10, 10]) translate([x, 0, 0]) peg();
`;
const statements = parseScad(source, { filename: "pegs.scad" });
const { scene, echoes, diagnostics } = await evaluateScad(source);
```

- Modules, functions, variables, expressions and child geometry syntax.
- List comprehensions, ranges, conditionals and C-style comprehension loops.
- Unicode identifiers normalized to NFC, with the Unicode identifier security
  profile; source locations and diagnostic callbacks.
- Explicit source-byte, syntax-node and parsing-depth limits, plus `AbortSignal`.
- Lexical function closures, dynamic special variables, tail calls, vector and
  matrix arithmetic, and evaluated module children.
- Include/use libraries loaded only through your supplied `readFile` callback.

`parseScad` returns `Statement[]` and preserves include/use declarations for the
caller. It does not open files, evaluate expressions or create geometry.
The default limits are 16 MiB of UTF-8 source, one million syntax nodes and 256
nested parser calls. Set `maxSourceBytes`, `maxNodes` and `maxDepth` to lower
limits for untrusted input. Invalid syntax throws `ScadSyntaxError` with its
source location. Undefined string escapes are reported through `onDiagnostic`.

`evaluateScad` returns the evaluated scene, echo messages and diagnostics.
Scene nodes contain operation names, evaluated parameters and child nodes;
they are not tessellated meshes yet. Ordinary variables keep OpenSCAD's scope
and assignment rules; `defines` supplies explicit top-level values. To load
libraries, supply `filename`, `readFile: (path) => Promise<Uint8Array>` and,
optionally, `libraryPaths`. File loading never falls back to the host filesystem.

Evaluation defaults to ten million steps, 128 nested non-tail calls, one million
generated values, 100,000 scene nodes and 16 MiB of diagnostic/echo output.
`maxSteps`, `maxCallDepth`, `maxValues`, `maxSceneNodes` and `maxOutputBytes` let
you bound those resources. Source loading shares the source-byte budget and
allows at most 1,024 files and 64 include levels. Evaluation yields periodically
and cancellation preserves the supplied signal's reason, including during file
loading. Unknown functions and modules produce diagnostics; this is not yet a
claim of complete OpenSCAD compatibility.
