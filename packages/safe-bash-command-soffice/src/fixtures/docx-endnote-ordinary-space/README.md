Recorded ordinary, left-aligned Word note text from
`@matbee/libreoffice-converter` 2.7.2 (`LibreOfficeDev 24.8.8.0.0`).
The original DOCX bytes are retained. `reference.json` records each input and
reference PDF SHA-256, then the blue text's `[character, x, top, font, size]`
glyph tuples in points. Coordinates come from the actual WASM PDFs, rounded to
five decimal places; tests allow 0.001 pt. Note labels are separate black text.

The varied-text cases cover Arial, Times New Roman and Courier New in endnotes
and footnotes, including equivalent XML run splits. The six `aa` cases record
repeated ordinary gaps with the same font and story controls. Tests use these
compact recordings and never invoke a native or live WASM reference converter.
