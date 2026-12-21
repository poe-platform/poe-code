The gzip files preserve the exact DOCX input bytes. Compact stroke measurements
were recorded with
`@matbee/libreoffice-converter` 2.7.2, wrapper
`b72a3d584bc28c5111afafcf25def7a24fb5fcb0`, LibreOfficeDev 24.8.8.0.0
Emscripten. The reference PDFs use the bundled Liberation fonts. No live oracle
runs in tests.

The twelve literal/list cases were revalidated after the common-NBSP change;
the twenty expanded cases cover AV/To pairs, multiple words, and leading,
repeated and trailing ordinary spaces. `wasm.json` retains exact input and
reference-PDF SHA-256 values plus stroke geometry extracted from those PDFs.
The synchronous glyph-array hashes and kerning-off command-PDF hashes protect
source revision `541369aa4e` before the paint fixes; they are preservation checks,
not claims of reference glyph equality. Both routes assert the recorded stroke
geometry. The kerned command glyphs are preserved separately by the command
regressions. Small prior glyph offsets remain outside this scope.

Three expanded synchronous pages retain prior offsets in the plain following
Body: Arial pair (+0.0125pt), Arial leading space (-0.02324pt), and Courier
repeated spaces (+0.00958pt). Their two underline strokes match the recorded
reference exactly; preserving glyphs intentionally preserves those differences.
