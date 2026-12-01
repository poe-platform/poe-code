`acrobat-word.pdf` is Apache PDFBox's `sampleForSpec.pdf` at revision
289a0b2c5bb15f5657ec8caa12da34532bf72cb9:
https://github.com/apache/pdfbox/blob/289a0b2c5bb15f5657ec8caa12da34532bf72cb9/pdfbox/src/test/resources/input/sampleForSpec.pdf

SHA256: bef74b4a96b426b56a87e7646d6e7b4e03e20793226df95af40d31ec68dfa8ec.
Apache License 2.0; see the PDFBox attribution in `packages/pdf-ast/THIRD_PARTY_NOTICES.md`.

`acrobat-word-no-underlines.pdf` is the same document with only these rectangle
fills removed from content stream 36: `90 662.94 51.18001 0.71997 re f`,
`90 651.06 51.18001 1.08 re f`, and `90 625.79999 61.98 1.25999 re f`.
Its unchanged text makes it a control for duplicate raster text.
