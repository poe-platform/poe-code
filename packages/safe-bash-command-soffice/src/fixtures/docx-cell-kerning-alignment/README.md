These twelve inputs cover Arial/Calibri, right/center alignment, and implicit,
explicitly disabled, and enabled automatic kerning on ordinary LEFT/RIGHT text.
`expected.json` records input/reference SHA-256 and glyph text and coordinates (y from the page top)
from actual `@matbee/libreoffice-converter` 2.7.2 (LibreOfficeDev 24.8.8 WASM,
wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0). No live oracle runs in tests.

The separate layout width completes font-metric portions in integer twips.
Paint advances and real kerning-pair behavior are independent. The command
route is asynchronous; the synchronous control calls `runSofficeCliSync`.
