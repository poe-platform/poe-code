The gzip files preserve the exact DOCX input bytes. Stroke measurements come
from actual `@matbee/libreoffice-converter` 2.7.2, wrapper
`b72a3d584bc28c5111afafcf25def7a24fb5fcb0`, LibreOfficeDev 24.8.8.0.0
Emscripten, using bundled Liberation fonts. No live oracle runs in tests.

The twelve literal/list cases were recorded again after the isolated double
underline fix. The twenty expanded cases cover AV/To pairs, multiple words,
and leading, repeated and trailing ordinary spaces. `wasm.json` records exact
input and reference PDF hashes and paths extracted from those reference PDFs.

Glyph-array, command-PDF and kerning-off synchronous PDF hashes protect source
revision `08bdde4fc6` before this paint change. They assert preservation, not
reference glyph equality. The prior plain following Body offsets in Arial pair,
Arial leading space and Courier repeated spaces remain outside this scope;
matching underline geometry does not establish full-page equality there.
