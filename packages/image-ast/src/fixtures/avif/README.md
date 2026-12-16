`rot1mir1.avif` is the original AV1 rotation/mirror fixture from [Pillow](https://github.com/python-pillow/Pillow/blob/9990410f002fe8e8667511e53f7454d71cb8fbda/Tests/images/avif/rot1mir1.avif), distributed under [Pillow's license](https://github.com/python-pillow/Pillow/blob/9990410f002fe8e8667511e53f7454d71cb8fbda/LICENSE).

SHA-256: `d0b9549c4033261c901d6e97ba5b92f76f67ba08b17dbae04d6f29c7ceb326a7`.
Stored dimensions are 427×640. Its primary item associates `irot=3` followed by `imir=0`, giving EXIF orientation 7 and displayed dimensions 640×427.

`icc_profile.avif` is the original [Pillow ICC fixture](https://github.com/python-pillow/Pillow/blob/9990410f002fe8e8667511e53f7454d71cb8fbda/Tests/images/avif/icc_profile.avif), under the same Pillow license.

SHA-256: `08e807a6eb9a475d696d85626fd84a5b7b224e551d4e43e63115a56dbbc0c284`.
Its 57×57 primary item associates both an ICC `prof` color property and `nclx`.
The 3144-byte ICC payload has SHA-256 `2b3aa1645779a9e634744faf9b01e9102b0c9b88fd6deced7934df86b949af7e` and description `sRGB IEC61966-2.1`.

`icc_profile.tif` is the native ImageMagick TIFF control generated with `magick icc_profile.avif icc_profile.tif`. It retains the exact same 3144-byte ICC profile.

`cicp-car-small.avif` is the [libvips HDR fixture](https://github.com/libvips/libvips/blob/eef6e64bb3d956be6c3757873fa3e0631b65cd3e/doc/images/cicp-car-small.avif), from HDRFrame, distributed with [libvips](https://github.com/libvips/libvips/blob/eef6e64bb3d956be6c3757873fa3e0631b65cd3e/COPYING).

SHA-256: `722ae067125be270fe783a998a243358fb54f9d2b962495e8bb1d7beeb8efafe`.
Its 640×360 primary item associates an ICC `rICC` profile, `nclx` CICP 9/16/0/1 and `clli` content-light levels 769,75.

The primary image also has `cdsc` references from EXIF and XMP items. The TIFF EXIF payload is 180 bytes and reports pixel dimensions 640×360. The 563-byte XMP packet reports `CreateDate=2026-05-15T12:14:17.469Z` and has SHA-256 `a80718c3f8f25f1b1122e2da00be3199c3bb2c0b9772328b71327fcf0bc894c8`.

`alpha-profile.avif` is a generated 64×48 RGBA image with a 588-byte ICC profile.
`alpha-profile.png` records its decode with Pillow 12.1 / libavif; alpha samples are 0, 85, 170 and 255.
