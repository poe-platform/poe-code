These 18 DOCX controls contain one explicit 12pt `Cell` run, zero cell padding,
and direct left/center/right alignment at 192pt and 192.1pt widths in Arial,
Times New Roman, and Courier New.

`metrics.json` records actual LibreOffice WASM 2.7.2 exports, using converter
wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0 and its bundled fonts. Origins
are PDF points measured from the top left. Input SHA-256 values identify the
unchanged controls. `paintOffsets` retain the existing source renderer's
relative glyph positions separately from the reference alignment origin.

The explanatory LibreOffice source at d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1
uses `Right() - GetLeftMargin() + 1` in `SwTextMargin::GetLineWidth`, subtracts
portion widths in `SwTextAdjuster::CalcRightMargin`, and moves all or integer
half of the remaining glue in `CalcFlyAdjust` / `SwGluePortion::MoveHalfGlue`.
That source revision is explanatory, not an attestation of the WASM build.
The recorded single-run controls do not qualify justified spacing, implicit
font sizes, or arbitrary tab/shaping contracts.
