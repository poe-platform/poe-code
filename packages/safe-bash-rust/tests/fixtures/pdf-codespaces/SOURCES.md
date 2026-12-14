The four small Helvetica PDFs map `(ABC)` to `XYZ`, varying only the ToUnicode
codespace: `<00> <FF>`, `<00> <7F>`, `<20> <7F>`, or the pair `<00> <3F>` and
`<40> <FF>`.

`codespace-corpus49.pdf` is the reduced veraPDF corpus document
`PDF_A-1b/6.3 Fonts/6.3.3.2 CIDFonts/veraPDF test suite 6-3-3-2-t01-pass-b.pdf`
from <https://github.com/veraPDF/veraPDF-corpus>. It retains an embedded Arial
Identity-H font with the two-byte codespace `<0000> <0689>` and extracts `t`.
`codespace-corpus49-full.pdf` changes its upper codespace bound to `FFFF`.

Recorded on 2026-12-14: Poppler `pdftotext -layout -nopgbrk` and the TypeScript
pdftotext command (0.0.19, PDF AST 0.0.248) returned exactly `XYZ\n` for all four
Helvetica files and `t\n` for both CID files. PDFium independently returned
`XYZ` and `t`; qpdf accepted all six files without syntax or stream errors.
The tests use these recorded expectations without running reference tools.
