These DOCX inputs exercise declared Aptos and a theme that selects Aptos. The
Arial control changes only the theme face. Reference PDFs were produced by
`@matbee/libreoffice-converter@2.7.2` (wrapper gitHead
`b72a3d584bc28c5111afafcf25def7a24fb5fcb0`), whose actual WASM PDFs identify
LibreOffice 24.8.8. No native LibreOffice oracle is used.

Reference measurements:

- `docx-font-aptos.docx`: “Font metric marker”, 12 pt, NotoSerif-Regular,
  width 112.392 pt.
- `docx-wrap-aptos.docx`: three lines in 108 pt: “Font metric”,
  “marker repeats”, “here”.
- `../columns-one.docx`: the existing identical input (originally named
  `columns-existing-one.docx`), 80 paragraphs, four pages, NotoSerif-Regular.
- `columns-existing-arial.docx`: the same 80 paragraphs, three pages.

Noto Serif is the pinned reference's fallback, not a genuine Aptos face or a
universal LibreOffice default. The tests retain only these font-related
expectations; other document-layout differences are outside their scope.
