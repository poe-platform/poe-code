These synthetic DOCX inputs use physical left alignment, Arial Western text,
DejaVu Sans complex text, and matching 9pt/18pt Western and complex sizes.
The 24 inputs cover header/footer/body, LTR/RTL paragraphs, and Latin A/Hebrew alef.

`metrics.json` records glyph coordinates directly from original source PDFs and
actual Matbee LibreOffice WASM 2.7.2 PDFs, wrapper
`b72a3d584bc28c5111afafcf25def7a24fb5fcb0`, embedded LibreOfficeDev 24.8.8.0.0.
Coordinates use the PDF bottom-left origin. Tests perform conversion in memory;
no reference runtime or native LibreOffice is required.

The qualified horizontal targets are LTR Hebrew headers/footers: x=90.2pt at
9pt and x=90.25pt at 18pt, in DejaVuSans. Latin and body LTR controls are exact.
RTL paragraph coordinates are unchanged controls, not exact parity claims.
The recorded 9pt Hebrew footer had a separate baseline residual: source y=38.1pt,
reference y=38.15pt (top-origin 753.90pt versus 753.85pt). The independent
line-box descent correction now on main resolves that residual in both LTR and
RTL paragraphs; these tests preserve it separately from the horizontal fix.
