Recorded ordinary ODT justification from `@matbee/libreoffice-converter` 2.7.2,
wrapper commit `b72a3d584bc28c5111afafcf25def7a24fb5fcb0`, reporting
LibreOfficeDev 24.8.8.0.0 Emscripten. The inputs are unchanged; `wasm.json`
records line text, baselines, font/size, and every glyph origin to 0.001pt.
Tests use these records without running LibreOffice.

Arial covers 12pt at 204pt and 504pt line widths, and 18pt at 204pt, with
left-aligned controls and final lines. Times New Roman covers 12pt and 18pt at
204pt with matching left controls. Justified Courier is an unchanged control.
The 18pt justified terminal blank has a separate, visually empty extraction
difference and is excluded for both proportional families. Final-line
distribution is outside these records.

The Times 12pt line “three four five six seven eight nine ten.” distinguishes
standard fitting metrics (187.296pt) from physical layout advances
(187.271484375pt). Their rounded twip widths differ before the glue budget is
divided among seven gaps. Fitting and embedded PDF glyph widths are unchanged.
The tests also check narrower/wider Times line budgets by adding or removing
a whole shared font/PDF and twip grid step per gap; those are arithmetic
invariants of the recorded first lines, not additional WASM recordings.

The explanatory LibreOffice source at
`d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1` is `SwTextAdjuster::CalcNewBlock`
and `SwTextMargin::GetLineWidth`, followed by `SwFntObj::DrawText` and
`PDFWriterImpl::drawHorizontalGlyphs`. It explains stored twip widths, the
inclusive line boundary, split space additions and PDF device arithmetic;
the recorded WASM coordinates are the reference for this regression.
