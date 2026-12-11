The two DOCX controls contain a bare OMML `12345` run and differ only in the
Normal style size (12pt versus 24pt). LibreOffice WASM from
`@matbee/libreoffice-converter@2.7.2` renders both with LiberationSerif at
11.95469pt (12pt nominal), spanning 29.99886pt. The wrapper reports gitHead
`b72a3d584bc28c5111afafcf25def7a24fb5fcb0`; its PDFs report LibreOffice 24.8.8.
The regression checks font, nominal size, actual glyph advances, extraction,
and unchanged source bytes. Paragraph baseline differences are outside its scope.
