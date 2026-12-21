Recorded actual `@matbee/libreoffice-converter@2.7.2` WASM exports, wrapper
revision `b72a3d584bc28c5111afafcf25def7a24fb5fcb0`. No live reference runtime.

The 18 exact inputs cover three fonts in ODT and independently WASM-produced
DOCX. Only the paragraph right indent varies. `wasm.json` records their input
hashes, line membership and visible glyph origins, fonts, sizes and colors.
Eight inputs cut in the blank after U+2060; ten slightly wider controls keep
the blank and its adjacent words joined. `boundaries.json` retains source XML
and recorded lines for neighboring ordinary-space/WJ widths, including the two
narrow Arial/Times single-space cases.

Writer `sw/source/core/text/guess.cxx`, `AdjustCutPos` and its blank-cut branch
explain the distinction: overflowing blanks bypass the break iterator. The
explanatory source revision is `d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1`.
The tests assert line membership and visible glyph properties; they do not
claim full PDF byte, vertical placement or pixel parity.
