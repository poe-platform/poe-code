# RTF bitmap paint origin

Twelve original patterned PNG inputs and compact image matrices recorded from
`@matbee/libreoffice-converter` 2.7.2 (LibreOffice WASM 24.8.8.0.0), wrapper
revision `b72a3d584bc28c5111afafcf25def7a24fb5fcb0`. Conversion used
`pdf:writer_pdf_Export:{"UseLosslessCompression":{"type":"boolean","value":"true"}}`.
The JSON records input/PDF SHA-256, exact PDF image CTMs, decoded RGB hashes,
and visible text. Tests use these recordings without running LibreOffice.
The additional text-paint hashes preserve the preceding implementation's glyph
positions, fonts and sizes (source `84c18b14ec8`); they are layout controls,
not a claim of reference text parity.
Buffered cell layout retains its existing six-point vertical padding; the test
checks the same one-twip paint correction relative to that unchanged layout.

Each body, inline, and cell placement uses the same 64×40 RGB PNG at authored
24×15, 48×30, 96×60, and 47.5×29.75 point sizes. Image CTMs retain those sizes;
their PDF Y translation is one twip (1/20 point) above the authored rectangle.
The reference's separate picture clip is outside this regression's scope.

LibreOffice core `d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1`,
`vcl/source/gdi/pdfwriter_impl.cxx`, `PDFWriterImpl::drawBitmap`, explains the
inclusive bottom-origin calculation: `rDestPoint + Point(0, rDestSize.Height()-1)`.
Writer frame geometry uses twips; RTF goal dimensions are converted from twips
to points by both import paths. The subtraction becomes +1/20 point in PDF Y.
This source explains the recording; it does not attest to the WASM build.
Authored frames, clipping rectangles, text, and layout advances are independent
of the bitmap paint origin. No full-page pixel parity is asserted.
