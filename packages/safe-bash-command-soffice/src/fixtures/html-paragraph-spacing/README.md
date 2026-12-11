HTML paragraph spacing reference produced by actual LibreOffice WASM through
`@matbee/libreoffice-converter@2.7.2` (wrapper gitHead
`b72a3d584bc28c5111afafcf25def7a24fb5fcb0`). The PDF reports LibreOffice 24.8.8.
Conversion: `createWorkerConverter().convert(bytes, {inputFormat: "html", outputFormat: "pdf"}, basename)`.

The two 12pt serif paragraph baselines are 30pt apart. Only paragraph separation
is asserted; page origins and embedded font differences are independent.
Writer's Text Body defaults are 115% leading and 5mm bottom spacing:
https://github.com/LibreOffice/core/blob/d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1/sw/source/core/doc/DocumentStylePoolManager.cxx#L698
This source revision is for inspection, not an attested WASM build commit.
