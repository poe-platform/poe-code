# PDF fixtures

`xmp-date-elements.pdf` derives from [veraPDF 6-7-2-t09-pass-m.pdf](https://github.com/veraPDF/veraPDF-corpus/blob/bb75f4f0073d9350dfd058c0162a367e6fadf25e/PDF_A-1b/6.7%20Metadata/6.7.2%20Properties/veraPDF%20test%20suite%206-7-2-t09-pass-m.pdf).
The source SHA-256 is `12d8fb5bd9f753fab7a5c6fd0495c7f40fc2131b3da8ec21764f53a466f28851`.
Its RDF property attributes were converted to equivalent child elements. It has
no Info dictionary or encryption and isolates XMP date presentation from
attribute extraction. Native ExifTool 13.55 returns both CreateDate and ModifyDate
as `2016:02:01 13:19:21+01:00`, including with `-n`.

## PDF Title/Author XMP control

`verapdf-title-author-xmp.pdf` is a metadata-only derivative of
[veraPDF 6-6-2-3-1-t16-fail-a.pdf](https://github.com/veraPDF/veraPDF-corpus/blob/bb75f4f0073d9350dfd058c0162a367e6fadf25e/PDF_A-2b/6.6%20Metadata/6.6.2%20Metadata%20streams/6.6.2.3%20Schemas/6.6.2.3.1%20General/veraPDF%20test%20suite%206-6-2-3-1-t16-fail-a.pdf).
The source SHA256 is `325ca99108366eee2a341e0d7d22e178aaa4dfe3dd16498b2c5d0abe3c0a7708`.
The control adds Info Title `Old title`, Author `Old author`, Producer `Known producer`,
and matching XMP dc:title/x-default and pdf:Author. Page content, ICC profile,
creator list and outlines are preserved. It tests that unsupported edits fail
without publishing partial metadata changes.

`verapdf-native-producer.pdf` uses the same veraPDF 6-6-2-3-1-t16-fail-a
source above, updated by native ExifTool 13.55 with
`exiftool -Producer="Assigned producer" -o result.pdf input.pdf`.
It retains the original revision as a prefix; both active Info and active XMP
contain `Assigned producer`. `verapdf-native-producer-compacted.pdf` is its
qpdf 12.4.2 `--object-streams=disable` rewrite, removing obsolete objects.
Both must read the same Producer, without changing the input bytes.

## Compressed PDF Info

`compressed-info-input.pdf` is the unmodified [veraPDF 6-1-12-t02-fail-a.pdf](https://github.com/veraPDF/veraPDF-corpus/blob/bb75f4f0073d9350dfd058c0162a367e6fadf25e/PDF_A-2b/6.1%20File%20structure/6.1.12%20Permissions/veraPDF%20test%20suite%206-1-12-t02-fail-a.pdf).
SHA256: `5b2239168498b600e3a5b4a60c664a4e50404666d3782aef57ea41f25b1091e6`.
Its Info dictionary is compressed. The `clean` control is a native qpdf rewrite;
`uncompressed` disables object streams. `distinct-author` changes only Info Author
to `Distinct Info author`, and `distinct-uncompressed` disables its object streams.
`xmp-only` removes Info while retaining XMP. Native ExifTool returns the real Info
Author for the first five controls and no Author for XMP-only; all retain XMP
Creator `veraPDF Consortium`. The source is a deliberate negative conformance
fixture with an existing invalid signature and malformed linearization hints.

## Compressed PDF catalog

The four catalog controls derive from the same `compressed-info-input.pdf` source
above. `unicode-info.pdf` has a compressed catalog and Info with Author
`QA 日本語 café` and Creator `Distinct Info Creator`. `catalog-noinfo.pdf` removes
Info; `catalog-uncompressed.pdf` disables object streams with native qpdf.
`catalog-incremental.pdf` is a native ExifTool Producer edit to
`Active XMP producer`. Native ExifTool 13.55 reads XMP Creator `veraPDF Consortium`
and CreatorTool `veraPDF Test Builder` from all four. Producer is
`veraPDF Test Builder 1.0 ` except in the incremental control. Author is absent
only in the no-Info control. These controls retain the source's already-invalid
signature and do not test signature validity.


The compact JPEGs in `jpeg-metadata/` are unchanged ExifTool test images from
https://github.com/exiftool/exiftool/tree/2200871d9cef988051d2a99d67df3bda6cbb30a8/t/images
(ExifTool's Perl Artistic/GPL licensing). Their selected `-j -n` results were
recorded with ExifTool 13.59 in `jpeg-metadata.test.ts`. Tests read these fixtures
and compare the recorded values without invoking a host metadata tool.
