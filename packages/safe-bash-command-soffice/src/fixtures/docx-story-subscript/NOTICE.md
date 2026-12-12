These DOCX fixtures exercise ordinary subscript in headers and footers: named
character-style inheritance, direct baseline reset, bold/italic, and split runs.

`metrics.json` records glyph sizes, relative baselines, font faces, and advances
from actual LibreOffice WASM PDFs produced by `@matbee/libreoffice-converter`
2.7.2 (LibreOfficeDev 24.8.8.0.0). All eight inputs were reconverted and the
measurements verified. Absolute header/footer placement is outside these checks.
The tests read these compact results without invoking a reference converter.
