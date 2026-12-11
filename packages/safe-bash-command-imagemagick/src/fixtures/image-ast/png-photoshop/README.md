`native.png` was generated with ImageMagick 7.1.2-36 Q16-HDRI from Pillow's [pil_sample_cmyk.jpg](https://github.com/python-pillow/Pillow/blob/9990410f002fe8e8667511e53f7454d71cb8fbda/Tests/images/pil_sample_cmyk.jpg), distributed under [Pillow's license](https://github.com/python-pillow/Pillow/blob/9990410f002fe8e8667511e53f7454d71cb8fbda/LICENSE).

Source JPEG SHA-256: `1086f923d60bb5d6c4f2d3f7f56ba5d315d98e6f19ee8c8797dabac630c8ae80`.

```sh
magick pil_sample_cmyk.jpg -colorspace sRGB native.png
```

The 100×100 PNG contains real Photoshop metadata, including a compressed `Raw profile type 8bim` text chunk larger than the 4,096-byte storage read window, Exif, and XMP. It exercises metadata and pixel decoding without requiring native ImageMagick during tests.
