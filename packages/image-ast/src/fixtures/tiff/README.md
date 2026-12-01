`multi-page-1.tiff` is the two-page CCITT Group4 fax fixture from LibreOffice core:
https://raw.githubusercontent.com/LibreOffice/core/8d2c7f9d472e7445b58f10df5fb1a365ebbb5573/vcl/qa/cppunit/graphicfilter/data/tiff/pass/multi-page-1.tiff

Source project license: MPL-2.0. SHA-256:
`accedd709045dff663cff112edb19548e992d8fb1195ca7852b8a4192a5fe2a3`.
Used to verify lossless 1-bit PDF output and independent page resolutions.

`hopper.iccprofile.tif` is the ICC-tagged RGB portrait from Pillow:
https://raw.githubusercontent.com/python-pillow/Pillow/9990410f002fe8e8667511e53f7454d71cb8fbda/Tests/images/hopper.iccprofile.tif

Source project license: HPND. SHA-256:
`c4656984ee90693d4c5cd8c649260e9ec44a1fa5ccda0dd3e5332ae3e7dbc6b9`.
Used to verify exact ICC preservation and unchanged pixels on TIFF input and PNG conversion.

`ExifTool.tif` is the camera-tagged LZW RGB sample from ExifTool:
https://raw.githubusercontent.com/exiftool/exiftool/3d7a0538324e9b04aa8930201b007009491321d2/t/images/ExifTool.tif

Source project license: Artistic License or GPL (same terms as Perl). SHA-256:
`ba7bd9a71eb2bb5a93ceaf851d4616d5df24f4cff752183045b679dd7ce65bce`.
Used to verify TIFF camera metadata, byte order, ICC, resolution, and pixels through PNG conversion, and exact IPTC author, copyright and keyword retention in JPEG APP13.

`custom-dir-exif-gps.tiff` is the EXIF/GPS custom-directory fixture from LibTIFF:
https://raw.githubusercontent.com/ArtifexSoftware/ghostpdl/aa5e4d93b223eb4193e3d846a53cf0182aa8752e/tiff/test/images/custom_dir_EXIF_GPS.tiff

Source license: [LibTIFF](LICENSE.libtiff.md). SHA-256:
`70bbe67a6d1db0e562690505578ef798f61969b8c609c8886bd8545b4f9c1126`.
Used to verify IFD/LONG EXIF and GPS pointers, exact ASCII properties, and metadata
preservation through PNG conversion without changing pixels or resolution.

`16bit.MM.cropped.tif` is the big-endian 16-bit grayscale sample from Pillow:
https://raw.githubusercontent.com/python-pillow/Pillow/9990410f002fe8e8667511e53f7454d71cb8fbda/Tests/images/16bit.MM.cropped.tif

Source project license: HPND. SHA-256:
`29fa0986fd81ccf61d715a7303cfbc9a52fc081e0a4e4bfd269e8976beea0d20`.
Used to verify TIFF DocumentName metadata and lossless 16-bit PNG conversion.

`profiles.jpg` is the descriptive-profile JPEG from Pillow:
https://raw.githubusercontent.com/python-pillow/Pillow/9990410f002fe8e8667511e53f7454d71cb8fbda/Tests/images/invalid-exif-without-x-resolution.jpg

Source project license: HPND. SHA-256:
`b7960b314cfcd89549e9e7546c1d1c47305d8f041e9d49764d32c145bcfd7a5a`.
Used to verify exact XMP, IPTC and Photoshop retention in TIFF output.

`g4-multi.tiff` is Pillow's three-page 3307×4677 Group4 fax sample:
https://raw.githubusercontent.com/python-pillow/Pillow/9990410f002fe8e8667511e53f7454d71cb8fbda/Tests/images/g4-multi.tiff

Source project license: HPND. SHA-256:
`6144e85767fa00b58fb6c584d2c0e0afcc22843721010a5a1ea2402b1d258fd9`.
Used to verify metadata-only TIFF reads without raster scratch allocations.
