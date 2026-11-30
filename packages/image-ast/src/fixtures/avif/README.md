`rot1mir1.avif` is the original AV1 rotation/mirror fixture from [Pillow](https://github.com/python-pillow/Pillow/blob/9990410f002fe8e8667511e53f7454d71cb8fbda/Tests/images/avif/rot1mir1.avif), distributed under [Pillow's license](https://github.com/python-pillow/Pillow/blob/9990410f002fe8e8667511e53f7454d71cb8fbda/LICENSE).

SHA-256: `d0b9549c4033261c901d6e97ba5b92f76f67ba08b17dbae04d6f29c7ceb326a7`.
Stored dimensions are 427×640. Its primary item associates `irot=3` followed by `imir=0`, giving EXIF orientation 7 and displayed dimensions 640×427.

`icc_profile.avif` is the original [Pillow ICC fixture](https://github.com/python-pillow/Pillow/blob/9990410f002fe8e8667511e53f7454d71cb8fbda/Tests/images/avif/icc_profile.avif), under the same Pillow license.

SHA-256: `08e807a6eb9a475d696d85626fd84a5b7b224e551d4e43e63115a56dbbc0c284`.
Its 57×57 primary item associates both an ICC `prof` color property and `nclx`.
The 3144-byte ICC payload has SHA-256 `2b3aa1645779a9e634744faf9b01e9102b0c9b88fd6deced7934df86b949af7e` and description `sRGB IEC61966-2.1`.

`icc_profile.tif` is the native ImageMagick TIFF control generated with `magick icc_profile.avif icc_profile.tif`. It retains the exact same 3144-byte ICC profile.
