Recorded ordinary ODT justification from `@matbee/libreoffice-converter` 2.7.2,
wrapper commit `b72a3d584bc28c5111afafcf25def7a24fb5fcb0`, reporting
LibreOfficeDev 24.8.8.0.0 Emscripten. The inputs are unchanged; `wasm.json`
records line text, baselines, font/size, and every glyph origin to 0.001pt.
Tests use these records without running LibreOffice.

Arial covers 12pt at 204pt and 504pt line widths, and 18pt at 204pt, with
left-aligned controls and final lines. Justified Courier is an unchanged control.
The 18pt justified terminal blank has a separate, visually empty extraction
difference and is excluded. Times New Roman and final-line distribution are
outside these records.

The explanatory LibreOffice source at
`d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1` is `SwTextAdjuster::CalcNewBlock`
and `SwTextMargin::GetLineWidth`, followed by `SwFntObj::DrawText` and
`PDFWriterImpl::drawHorizontalGlyphs`. It explains stored twip widths, the
inclusive line boundary, split space additions and PDF device arithmetic;
the recorded WASM coordinates are the reference for this regression.
