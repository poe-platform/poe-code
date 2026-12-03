`../gray16-subbyte.png` is ArtifexSoftware/ghostpdl's `libpng/contrib/testpngs/gray-16-1.8-tRNS.png` at commit `aa5e4d93b223eb4193e3d846a53cf0182aa8752e`:
https://raw.githubusercontent.com/ArtifexSoftware/ghostpdl/aa5e4d93b223eb4193e3d846a53cf0182aa8752e/libpng/contrib/testpngs/gray-16-1.8-tRNS.png

SHA256: `5b7b3179a4ad997f1d12ae020cb28536d89e71086118bd93e5774cd2de14e236`.
It contains all 65,536 opaque grayscale samples in a 256×256 image.

`depth{1,2,4,8}.png` are reference outputs from ImageMagick 7.1.2-32 Q16-HDRI:
`magick ../gray16-subbyte.png -depth N depthN.png`.
The tests compare PNG storage depth/color type and decoded RGBA16 samples.

`reducible16.png` and `precise16.png` derive from Chromium PDFium's
`testing/resources/pixel/bug_1430333_expected_skia.pdf.0.png` at
`a84323421e94f484faca52dd9d027934eba42ab8`:
https://raw.githubusercontent.com/chromium/pdfium/a84323421e94f484faca52dd9d027934eba42ab8/testing/resources/pixel/bug_1430333_expected_skia.pdf.0.png

Original SHA256: `8f696164cb2911f8ebe338b803b99295a931a4a49f8c8d704fd06fa419aa497b`.
ImageMagick 7.1.2-32 Q16-HDRI generated the fixtures with:

```sh
magick input.png -depth 16 -define png:color-type=0 -define png:bit-depth=16 reducible16.png
magick reducible16.png -evaluate Subtract 0.0015259021896696422% -define png:color-type=0 -define png:bit-depth=16 precise16.png
```

Native automatic output uses 8-bit gray for `reducible16.png` and 16-bit gray for
`precise16.png`, including with `-define png:color-type=0`. Explicit
`-define png:bit-depth=16` preserves both sources; `-depth 8` converts both to
the same pixels as the reducible source.
