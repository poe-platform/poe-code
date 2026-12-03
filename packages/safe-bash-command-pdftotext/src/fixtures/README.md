`acrobat-word.pdf` is Apache PDFBox's `sampleForSpec.pdf` at revision
289a0b2c5bb15f5657ec8caa12da34532bf72cb9:
https://github.com/apache/pdfbox/blob/289a0b2c5bb15f5657ec8caa12da34532bf72cb9/pdfbox/src/test/resources/input/sampleForSpec.pdf

SHA256: bef74b4a96b426b56a87e7646d6e7b4e03e20793226df95af40d31ec68dfa8ec.
Apache License 2.0; see the PDFBox attribution in `packages/pdf-ast/THIRD_PARTY_NOTICES.md`.

`acrobat-word-no-underlines.pdf` is the same document with only these rectangle
fills removed from content stream 36: `90 662.94 51.18001 0.71997 re f`,
`90 651.06 51.18001 1.08 re f`, and `90 625.79999 61.98 1.25999 re f`.
Its unchanged text makes it a control for duplicate raster text.

`type3-handwriting.pdf` is Mozilla PDF.js's `issue14953.pdf` at revision
9e2f31c8438ce32e38c4ef686c4698778315e708:
https://github.com/mozilla/pdf.js/blob/9e2f31c8438ce32e38c4ef686c4698778315e708/test/pdfs/issue14953.pdf

SHA256: 9f197ad954ac7c36f24466e791102c78087b6329e072f701e609d7035cebbd24.
See the PDF.js attribution in `packages/pdf-ast/THIRD_PARTY_NOTICES.md`.
The Type3 character programs paint handwritten letters as paths.

`qpdf-quarter-turn.pdf` is qpdf's `direct-dr-out.pdf` at revision
534fa9a3c02378ea4725d9361dde16bf3d3d3d32:
https://github.com/qpdf/qpdf/blob/534fa9a3c02378ea4725d9361dde16bf3d3d3d32/qpdf/qtest/qpdf/direct-dr-out.pdf

SHA256: 79bbebc4d7920447ebbcb0220fd846fbbb28ef4a744cd7b47d7f42eae4c33100.
Apache License 2.0; see the qpdf attribution in `packages/pdf-ast/THIRD_PARTY_NOTICES.md`.
The upward Courier form label exercises HTML anchors separately from selection bounds.

`pdfjs-issue8424.pdf` is Mozilla PDF.js's `test/pdfs/issue8424.pdf` at revision
9e2f31c8438ce32e38c4ef686c4698778315e708 (Apache-2.0).
SHA256: a84a85f3620d30d9e61092a25ced56393093200767e54fbdf161715584ee0b73.
See the PDF.js attribution in `packages/pdf-ast/THIRD_PARTY_NOTICES.md`.
Its 94 Korean glyphs form a grid with gaps smaller than an ordinary column threshold.
`pdfjs-issue8424-wide.pdf` changes only the five horizontal TD operands from
1.44/1.4373 to 2, widening those gaps from about 7pt to 16pt.
`pdfjs-issue8424-positions.json` records the original glyph text and coordinates
from Poppler 26.08 at its default 1.5 zoom.

`type1c-ligature.pdf` reduces PDFium's `testing/resources/bug_1029.pdf`
(revision `a84323421e94f484faca52dd9d027934eba42ab8`) to the content stream
`BT /T1_0 24 Tf 72 700 Td <6e6f746902636174696f6e> Tj ET`, retaining its
embedded fonts. Code 02 names the CFF `fi` glyph; extraction should produce
`notification` while preserving the glyph's outline and advance.

`meiryo-metrics.pdf` is Mozilla PDF.js's `issue8570.pdf` at revision
9e2f31c8438ce32e38c4ef686c4698778315e708:
https://github.com/mozilla/pdf.js/blob/9e2f31c8438ce32e38c4ef686c4698778315e708/test/pdfs/issue8570.pdf

SHA256: 86b6c3c00fa7c49164c5331680bf0e19be3728845256332ddb7fdd52d45895ab.
See the PDF.js attribution in `packages/pdf-ast/THIRD_PARTY_NOTICES.md`.
Its embedded font exceeds the HTML ascent/descent limits while its text selection bounds remain uncapped.

`pdfjs-issue18768.pdf` is the negative Type3 font-size regression from
[Mozilla PDF.js](https://github.com/mozilla/pdf.js/blob/9e2f31c8438ce32e38c4ef686c4698778315e708/test/pdfs/issue18768_word_spaces.pdf)
(Apache-2.0). SHA-256: `fe2ac9bb8ac27d140cc4d3f29b7bf5ab636f096f37a2139f7b7ca23799d93769`.

`type3-unused-m.pdf` adds an unused 600-unit `m` glyph to font object 4 in
`pdfjs-issue18768.pdf`. Pages 5–6 render identically; both fonts export at 15px
in native Poppler, regardless of whether that unused glyph is present.

`pdfium-empty-xref.pdf` is Chromium PDFium’s `testing/resources/empty_xref.pdf`
at a84323421e94f484faca52dd9d027934eba42ab8. Copyright 2014 The PDFium Authors;
BSD terms are in `packages/pdf-ast/licenses/PDFIUM-BSD.txt`.
https://raw.githubusercontent.com/chromium/pdfium/a84323421e94f484faca52dd9d027934eba42ab8/testing/resources/empty_xref.pdf
SHA256: e2b954b03b4c971bfee4e5d79712b2f32d13b54536799d0d0256d5fd13b79b9a.
`pdfium-empty-xref-vector.pdf` is a clean qpdf rewrite with
`q 1 0 0 rg 20 140 100 30 re f Q` prepended to paint a red rectangle.
`outline-destination.pdf` and `outline-removed.pdf` derive from veraPDF's
`veraPDF-corpus` at `bb75f4f0073d9350dfd058c0162a367e6fadf25e`,
`PDF_A-2b/6.6 Metadata/6.6.2 Metadata streams/6.6.2.3 Schemas/6.6.2.3.1 General/veraPDF test suite 6-6-2-3-1-t09-fail-d.pdf`.
The original SHA-256 is `217a2c71a81222d29a652e65a689b7b9c6aa4202d4f41b73f45118440e08cbdd`.
The first adds a page-one `/Fit` outline destination; the second removes the
catalog outline. Both preserve the vector page and cover optional outline
publication failures on the filesystem command route.

`hebrew-mirrored.pdf` is PDFium's `testing/resources/hebrew_mirrored.pdf` at revision
`a84323421e94f484faca52dd9d027934eba42ab8`:
https://github.com/chromium/pdfium/blob/a84323421e94f484faca52dd9d027934eba42ab8/testing/resources/hebrew_mirrored.pdf

SHA256: 1023771b723835b53c3078ae872ad702e8e9aa411ff3304cab4d11f4b6f3af8e.
PDFium BSD license; embedded NotoSansHebrew uses the SIL Open Font License.
See `packages/pdf-ast/licenses/PDFIUM-BSD.txt` and `packages/pdf-ast/licenses/NOTO-OFL.txt`.

`tagged-table.pdf` is veraPDF-corpus revision
`bb75f4f0073d9350dfd058c0162a367e6fadf25e`,
`PDF_UA-1/7.2 Text/7.2-t15-pass-b.pdf`:
https://raw.githubusercontent.com/veraPDF/veraPDF-corpus/bb75f4f0073d9350dfd058c0162a367e6fadf25e/PDF_UA-1/7.2%20Text/7.2-t15-pass-b.pdf
SHA256: `6f557d610c044f1ee1aab353099ad209ed8211c5cc536b6e3ec2d9419032847b`.
`tagged-table-xref-fixed.pdf` includes the omitted xref stream self-entry;
`tagged-table-clean.pdf` is a native qpdf rewrite. All three cover flowing HTML
row order, including a heading split across embedded font subsets.
