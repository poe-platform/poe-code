A 200×100 reduction of the PDFBox ligature document also retained as
`packages/pdf-ast/src/fixtures/pdfbox-3044-ligatures.pdf`. Its embedded
AEXPIG+Times-Roman CFF program paints byte codes 2 and 3 (`fi` and `fl`).
The font program includes its original URW copyright notice.

`input.pdf` SHA-256: `d54c5e318251da0e5c8588ce86783252dacb31b189fac93c453602e2f0fc99f8`

`poppler.png` (144 dpi) and `pdfium.png` (72 dpi) are recorded independent renders.
Tests compare the visible glyph masks, allowing antialiasing and hinting differences;
they do not invoke either reference renderer.
