# OpenSCAD engine

Read OpenSCAD source into a structured syntax tree without running a native
program or executing JavaScript from the input.

```ts
import { parseScad } from "@poe-platform/openscad-engine";

const statements = parseScad(`
  module peg(radius = 3) { cylinder(r = radius, h = 12); }
  for (x = [-10, 10]) translate([x, 0, 0]) peg();
`, { filename: "pegs.scad" });
```

- Modules, functions, variables, expressions and child geometry syntax.
- List comprehensions, ranges, conditionals and C-style comprehension loops.
- Unicode identifiers normalized to NFC, with the Unicode identifier security
  profile; source locations and diagnostic callbacks.
- Explicit source-byte, syntax-node and parsing-depth limits, plus `AbortSignal`.

`parseScad` returns `Statement[]` and preserves include/use declarations for the
caller. It does not open files, evaluate expressions or create geometry.
The default limits are 16 MiB of UTF-8 source, one million syntax nodes and 256
nested parser calls. Set `maxSourceBytes`, `maxNodes` and `maxDepth` to lower
limits for untrusted input. Invalid syntax throws `ScadSyntaxError` with its
source location. Undefined string escapes are reported through `onDiagnostic`.
