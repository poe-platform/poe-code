# Type3 raster reference

`input.pdf` is a synthetic three-page PDF: Helvetica and Courier controls followed by a Type3 `/A` glyph. The glyph declares width 600, FontMatrix `[.001 0 0 .001 0 0]`, and paints a 600 × 700 rectangle using `d1` and `re f`. The third page places it at (20, 20) with font size 20 on an 80 × 80 page.

`poppler.png` records page 3 at 360 DPI (400 × 400); `pdfium.png` records it at 72 DPI (80 × 80). The public native-command regression compares decoded pixels with both recorded renders at their respective resolutions. PDFium pixels and Poppler interiors match exactly; the comparison permits only Poppler’s recorded one-pixel, at-most-32-level antialias fringe around the rectangle. Native reference tools are not run by tests.

SHA-256:

- `input.pdf`: `4a4e03271eb7e9cf0c2266b32832bc763ac17a0b086ea499aef3fde3d0721cb4`
- `poppler.png`: `258d10b32d3d1fd6cd88da90a6f65686a2c88ce1ada3d337ab7a143fcda68e5f`
- `pdfium.png`: `b447e0a2985ced3986938a642a25aed88ee235dfb3045f66d28b492d60e28407`
