These 18 synthetic DOCX controls exercise ordinary subscript and baseline runs in
Arial, Times New Roman and Courier New at 8, 12 and 24 points. The source DOCX
bytes are retained unchanged. `metrics.json` records glyph sizes and vertical
positions from LibreOffice WASM 24.8.8.0.0 through
`@matbee/libreoffice-converter@2.7.2`; no native reference runs in tests.

The reference identifies LibreOffice source revision
`d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1`. Positions use PDF bottom-origin points.
Horizontal rounding differences are outside these controls' assertions.
