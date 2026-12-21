Recorded actual `@matbee/libreoffice-converter@2.7.2` WASM exports, wrapper
revision `b72a3d584bc28c5111afafcf25def7a24fb5fcb0`, LibreOfficeDev 24.8.8.0.0
Emscripten. The 24 narrow ODT inputs cover Arial, Times New Roman and Courier New
at 12pt, widths 31.9/32/32.1/40pt, with and without U+2060. Nine additional inputs
repeat words across ordinary, equivalent and colored spans. Each repeats its
paragraph after a reset.

`wasm.json` records input SHA-256, lines without trimming their leading blanks,
and every visible glyph's character, top-left origin in points, font, size and
RGB8 color. Three small 144-DPI pixel windows record the first and last columns
with red below 200, rasterized from the actual WASM PDFs with pdf-ast. These
windows catch visible shifts without storing full reference PDFs or images.

Writer `sw/source/core/text/guess.cxx`, `AdjustCutPos`, separates the painted
break position from the source cut after blanks. `portxt.cxx` gives that consumed
range a zero-width `SwHolePortion`, which paints no ordinary PDF text or
decoration. Explanatory revision `d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1`
is source context, not attestation of the WASM build.

The tests use these recordings without a live oracle. Additional repeated-word,
joined-group and formatting-boundary checks preserve source styles. They do not
claim blanket PDF byte or pixel parity. Tiny float color serialization changes
are compared as RGB8. The synchronous API exposes neither cancellation nor
configurable byte limits; command tests cover those controls through the API
that supports them. The synchronous failure check preserves the previous output.
