These six full-line glyph records come from Matbee 2.7.2,
LibreOfficeDev 24.8.8.0.0 Emscripten (wrapper
`b72a3d584bc28c5111afafcf25def7a24fb5fcb0`). The test reconstructs their
single-paragraph ODT content: Arial 12pt, Letter paper, 54pt margins,
left/center/right alignment, with and without the last ordinary XML space.
Coordinates are rounded to 0.001pt; tests do not invoke a reference renderer.

Writer's `SwTextGuess::Guess` calls `SwFntObj::GetTextSize` for the text
portion, including its closing ordinary space. `OutputDevice::GetTextArray`
rounds physical font advances to integer twips. The retained parser's separate
whitespace range does not introduce a font boundary. This line's physical
advance is 306.181640625pt (306.20pt rounded); its standard-font fit advance
is 306.168pt (306.15pt rounded). Fitting and PDF glyph advances stay separate.
Explanatory source: LibreOffice `d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1`,
not an attestation of the WASM build.

The ±0.1pt paragraph-margin variants are arithmetic controls, not additional
oracle captures. They preserve the line and shift its full geometry by the
corresponding integer-twip alignment amount.
