PDFium radial shading regression fixtures from commit `a84323421e94f484faca52dd9d027934eba42ab8`:

https://github.com/chromium/pdfium/tree/a84323421e94f484faca52dd9d027934eba42ab8/testing/resources/pixel

The `.in` templates and `_expected_skia.pdf.0.png` images are unchanged upstream fixtures. The PDFs
were expanded with PDFium's `testing/tools/fixup_pdf_template.py`, which fills
stream lengths and cross-reference offsets without changing their content.
The accompanying BSD license applies.

Native tests compare the original pixel references, allowing small differences
from pixel-center sampling and color quantization. The Skia references preserve
unpainted regions beyond a zero-radius endpoint; PDFium's AGG backend instead
paints the start color there when a radial cone is degenerate.
