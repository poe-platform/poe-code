`metrics.json` records 15 actual WASM PDF exports from the exact DOCX generators
in `docx-cell-alignment.test.ts`. Input and PDF SHA-256 values identify each
recording. The reference is @matbee/libreoffice-converter 2.7.2, wrapper
b72a3d584bc28c5111afafcf25def7a24fb5fcb0, embedded LibreOfficeDev 24.8.8.0.0
Emscripten and its bundled fonts. No native LibreOffice or live oracle runs in CI.

The controls retain the two-column margin/multiline matrix and the inherited
alignment, accented words, and long-word wrapping cases. Their OOXML package
relationships, fixed table/cell widths, style names, and compatibility mode 15
are explicit so Writer reads the intended table. Arial 10pt retains the explicitly selected alignment-test typography; zero
kerning isolates alignment from shaping.
The unchanged attached right-cell fixture remains a separate reference check.

Origins are PDF points measured from the top left, independently extracted
with PyMuPDF and rounded to four decimal places. `fonts` contains integer widths
from the reference PDF's `/Widths` and `/ToUnicode`, in units of 1/1000 em.
These paint advances are checked separately from recorded Writer line origins;
they are not used to calculate alignment. Trailing spaces at wrap boundaries
are omitted from the recorded line text, as in the source renderer. Internal
spaces, every visible glyph, line breaks, baselines, and the 0.002pt tolerance
are retained. These controls do not qualify implicit kerning or arbitrary
mixed-format shaping.
