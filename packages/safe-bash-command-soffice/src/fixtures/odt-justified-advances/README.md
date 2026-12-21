Recorded ordinary ODT justification from `@matbee/libreoffice-converter` 2.7.2,
wrapper commit `b72a3d584bc28c5111afafcf25def7a24fb5fcb0`, reporting
LibreOfficeDev 24.8.8.0.0 Emscripten. The inputs are unchanged; `wasm.json`
records line text, baselines, font/size, and every glyph origin to 0.001pt.
Tests use these records without running LibreOffice.

Arial covers 12pt at 204pt and 504pt line widths, and 18pt at 204pt, with
left-aligned controls and final lines. The reduced Arial 12pt paragraph
“three four five six seven eight Tail” covers 174pt and 204pt widths with
matching left controls. These four pages also match the recorded PDFs pixel
for pixel at 144, 288 and 576 DPI. Times New Roman covers 12pt and 18pt at
204pt with matching left controls. Justified Courier is an unchanged control.
The 18pt justified terminal blank has a separate, visually empty extraction
difference and is excluded for both proportional families. Final-line
distribution is outside these records.

The Times 12pt line “three four five six seven eight nine ten.” distinguishes
standard fitting metrics (187.296pt) from physical layout advances
(187.271484375pt). Their rounded twip widths differ before the glue budget is
divided among seven gaps. Fitting and embedded PDF glyph widths are unchanged.
For the reduced Arial first line, standard width is 156.072pt and physical
width is 156.08203125pt: 3121 versus 3122 rounded twips. The inclusive 174pt
line budget is 3481 twips, so division among five gaps produces 72 versus
71 whole twips per gap. The existing PDF device arithmetic turns that
difference into 0.048pt of extra paint advance per gap.
The tests also check narrower/wider Times and reduced Arial line budgets by
adding or removing a whole shared font/PDF and twip grid step per gap; those
are arithmetic invariants of the recorded first lines, not additional WASM
recordings.

The explanatory LibreOffice source at
`d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1` is `SwTextAdjuster::CalcNewBlock`
and `SwTextMargin::GetLineWidth`, followed by `SwFntObj::DrawText` and
`PDFWriterImpl::drawHorizontalGlyphs`. It explains stored twip widths, the
inclusive line boundary, split space additions and PDF device arithmetic;
the recorded WASM coordinates are the reference for this regression.

`sync-times-wasm.json` records the same actual WASM build for four reduced
Times paragraphs: 12pt/18pt, left/justify, 204pt width, two repetitions of
“One two three four five six seven eight nine ten.” without a terminal blank.
The synchronous tests construct these inputs in memory and check every glyph,
including final lines, plus the neighboring-width arithmetic invariants above.
The synchronous Times path uses the same physical-width budget, cumulative
1/120pt positions and origin-aware PDF adjustments as the retained renderer;
standard fitting and real style-portion boundaries keep their existing rules.
