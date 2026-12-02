# PDF fixtures

`xmp-date-elements.pdf` derives from [veraPDF 6-7-2-t09-pass-m.pdf](https://github.com/veraPDF/veraPDF-corpus/blob/bb75f4f0073d9350dfd058c0162a367e6fadf25e/PDF_A-1b/6.7%20Metadata/6.7.2%20Properties/veraPDF%20test%20suite%206-7-2-t09-pass-m.pdf).
The source SHA-256 is `12d8fb5bd9f753fab7a5c6fd0495c7f40fc2131b3da8ec21764f53a466f28851`.
Its RDF property attributes were converted to equivalent child elements. It has
no Info dictionary or encryption and isolates XMP date presentation from
attribute extraction. Native ExifTool 13.55 returns both CreateDate and ModifyDate
as `2016:02:01 13:19:21+01:00`, including with `-n`.
