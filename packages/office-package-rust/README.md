# Office Package Rust

Inspect and assemble Office document parts, parse their XML, and write deterministic ZIP packages. Use the same Rust layer for OOXML packaging and DrawingML geometry.

```mermaid
flowchart LR
    Input["Office XML and binary parts"] --> Work["Package and geometry model"]
    Work --> Output["Office ZIP bytes"]
```

## Get started

```rust
use office_package_rust::{Package, Part};
let package = Package { parts: vec![Part::new("word/document.xml", b"<document/>".to_vec())] };
let bytes = package.write()?;
# Ok::<(), String>(())
```

## Usage notes

`write_async().await` uses the same serializer, yielding while validating parts,
calculating CRCs and copying archive data. Hosts can cancel by dropping the future
between polls; synchronous `write()` drives it to completion.

`Package.parts` remains editable until serialization. `write` rejects duplicate,
absolute or escaping names and oversized archives. The `xml` module exposes the
existing namespace-aware streaming parser used by the Rust shell. Shared shell
and document consumers use the same implementations. `geometry::read` evaluates
preset/custom geometry into the shared vector AST, including adjusted paths,
Bézier curves, elliptical arcs, independent path paint and text regions. Horizontal
and vertical connectors retain zero-size axes and unscaled EMU paths. It takes
point dimensions and a work budget; XML stays unchanged. Final coordinates and
allocation are bounded, and malformed or unknown geometry returns an error.
`geometry::line_ends` produces independent vector paths for open, triangular,
stealth, diamond and oval markers using straight or Bézier endpoint tangents.
It reuses the presentation engine’s marker sizing and keeps thin arrows visible.
`geometry::compound_line` expands double, thick/thin and triple outlines into
filled paths, including curved/open paths, caps, joins, dashes and closed seams.
Gaps remain transparent. It shares the caller’s work budget and preserves the
source geometry and XML; single lines keep the existing stroke renderer.

The 187 preset definitions and guide/arc semantics are ported from Apache POI
at `52401ba0d834014c098a60873f24022ee401df3f` (`poi/src/main/resources/org/apache/poi/sl/draw/geom/presetShapeDefinitions.xml`
and `poi/src/main/java/org/apache/poi/sl/draw/geom`). Eight redundant final zero
operands in circular-arrow formulas were removed without changing POI's results.
`geometry_tests.rs` ports `TestPresetGeometries`, `TestFormulaParser`, and
`TestXSLFArcTo` cases and adds aspect-ratio, adjustment, paint and budget checks.
Java-only hexadecimal/suffixed numeric literals are rejected as invalid
DrawingML coordinates. Apache license and notice text accompany the source.
