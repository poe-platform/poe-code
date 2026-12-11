`strip.tif` is Pillow's original [tiff_strip_cmyk_jpeg.tif](https://github.com/python-pillow/Pillow/blob/9990410f002fe8e8667511e53f7454d71cb8fbda/Tests/images/tiff_strip_cmyk_jpeg.tif), distributed under [Pillow's license](https://github.com/python-pillow/Pillow/blob/9990410f002fe8e8667511e53f7454d71cb8fbda/LICENSE).

SHA-256: `a5fd8b842c1b6b4811fae7a67b96e62ba72dba269e837754540ba8aa7a33a3c3`.

The 100×100 image contains red lettering on black, encoded as four CMYK JPEG components with shared JPEGTables. Independent references were produced with ImageMagick 7.1.2-35 Q16-HDRI:

```sh
magick strip.tif -depth 8 -compress Zip lossless.tif
magick strip.tif -colorspace sRGB -resize 50% small.png
```

`lossless.tif` preserves the decoded ink samples and also checks lossless CMYK decoding. `small.png` checks the explicit sRGB conversion and resize.

`ink-0.jpg` and `ink-1.jpg` are independent 16×16 constant CMYK JPEGs produced with `magick -size 16x16 -depth 8 cmyk:input -quality 100 -sampling-factor 1x1 output.jpg`. Their raw ink pixels are `(51,102,153,204)` and `(204,153,102,51)`; native JPEG decoding yields `(51,103,153,204)` and `(204,152,102,51)` after the YCCK transform. Tests wrap them in consecutive strips or tiles, with embedded or shared JPEG tables, to check ink preservation and scratch-storage reuse.
