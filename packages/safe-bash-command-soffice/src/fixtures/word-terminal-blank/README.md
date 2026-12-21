Recorded PDF behavior from `@matbee/libreoffice-converter@2.7.2` (actual WASM, wrapper revision `b72a3d584bc28c5111afafcf25def7a24fb5fcb0`). No native LibreOffice or live oracle is used by these tests.

The 132 cases cover Arial, Times New Roman and Courier New, ordinary blanks, WJ, FEFF and ZWSP, nonfitting/fitting/wide lines, and single underline or character background. Half are ODT inputs and half are independently WASM-generated DOCX inputs. Each paragraph repeats after a full-width Reset paragraph.

`parts` deduplicates the exact UTF-8 ZIP entry contents; each sample maps archive entry names to their indices. Input hashes identify the original ZIP bytes (tests repack entries in memory); PDF hashes identify the recorded WASM exports. Lines retain terminal blanks, visible glyph x positions, baseline, font, size and color. Standalone dummy blank portions emitted for next-line underlines are excluded. Drawings retain the recorded bounds.

The regression owns only the preceding line's terminal blank and decoration. FEFF next-line underline metrics and common origins are excluded. The synchronous ODT renderer's absent character backgrounds and existing underline rounding are explicit limitations; retained ODT and both DOCX routes check background bounds. The current background inputs also match the recorded full-page rasters at 144, 288 and 576 DPI in ad-hoc validation.
