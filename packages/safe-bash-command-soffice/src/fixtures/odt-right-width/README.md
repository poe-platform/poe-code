Recorded Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 Emscripten glyphs,
wrapper `b72a3d584bc28c5111afafcf25def7a24fb5fcb0`, frozen support
`45363cd37d67fe0649e423ea047246bf2a7331fa`. Coordinates are rounded to
0.001pt. Tests reconstruct the single-paragraph ODTs in memory: Letter paper,
54pt page margins, 120pt right paragraph margin, no trailing space.
`nine ten.` and `ten.` cover Times New Roman 12/18pt and Arial 12pt at
left, center and right alignment. No live reference renderer runs in tests.

Writer's `SwTextGuess::Guess` / `SwFntObj::GetTextSize` measure the complete
physical font portion, including internal spaces. `OutputDevice::GetTextArray`
rounds that width to integer twips before `CalcRightMargin` / `CalcFlyAdjust`
move the remaining glue. For Times 12pt, `nine ten.` measures 41.3203125pt
physically (826 twips), versus 41.328pt with standard metrics (827 twips).
The inclusive 384pt line budget therefore places its first glyph at 396.85pt,
including the existing 0.1pt body origin. Fitted breaks and PDF advances keep
their separate metrics. Explanatory source is LibreOffice
`d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1`, not exact WASM build attestation.

The ±0.1pt margin variants are whole-twip arithmetic controls, not additional
reference recordings. They preserve the text and shift every right-aligned
glyph equally.
