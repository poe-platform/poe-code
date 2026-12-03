`radial-gradient.png` is PDFium's
[`radial_shading_point_at_border_no_extend_expected.pdf.0.png`](https://raw.githubusercontent.com/chromium/pdfium/a84323421e94f484faca52dd9d027934eba42ab8/testing/resources/pixel/radial_shading_point_at_border_no_extend_expected.pdf.0.png),
revision `a84323421e94f484faca52dd9d027934eba42ab8` (BSD-3-Clause).
SHA-256: `9ec8f1c972bfa8a3310b9e21631344fd81c30341343f83b08241001ceb89db72`.

This opaque 300×400 image exercises WebP deblocking at quality 75. In the
60×60 interior at (120,270), independently decoded with ImageMagick/libwebp,
unfiltered output had RGB MAE 1.62185, RMSE 2.08624, and mean absolute
source-relative gradient error 1.49296 across horizontal/vertical 4-pixel
boundaries. Normal VP8 filtering gives 1.14861, 1.50034, and 0.84593 respectively.
The regression bounds both pixel and boundary error; no native bitstream or
exact lossy pixel match is required. Full-size and nearest-neighbor 4× crops
were also visually checked.
