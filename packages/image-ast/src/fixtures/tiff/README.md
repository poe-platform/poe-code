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
