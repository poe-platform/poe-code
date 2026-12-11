The HTML inputs and reference PDFs are the original LibreOffice WASM outputs from
`@matbee/libreoffice-converter@2.7.2` (wrapper gitHead
`b72a3d584bc28c5111afafcf25def7a24fb5fcb0`). The PDFs report LibreOffice 24.8.8.
They were generated with `createWorkerConverter().convert(bytes,
{inputFormat: "html", outputFormat: "pdf"}, basename)`.

Both pages are Letter. The explicit Arial 12pt paragraph starts at approximately
(56.8, 39.6) points from the top left. The unstyled paragraph starts at
(56.8, 39.55), using Liberation Serif 12pt. These fixtures compare page geometry
and text size. Standard PDF font ascent differences are allowed up to one point
vertically.
