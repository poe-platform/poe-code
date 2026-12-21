The thirty compact records come from actual `@matbee/libreoffice-converter@2.7.2`
WASM exports (LibreOfficeDev 24.8.8.0.0, wrapper revision
`b72a3d584bc28c5111afafcf25def7a24fb5fcb0`). Tests use saved geometry only.

The inputs use Arial, Times New Roman and Courier New at 12pt, narrow paragraph
widths of 32/32/40pt and a wide 72pt control, with zero or two counted leading
spaces. Eighteen further records use 36/44/72pt widths and one or three counted
leading spaces in the same three fonts. The source paragraphs repeat around a reset paragraph. Records retain
all painted blanks, line membership, baselines, glyph origins, font and size;
the authored color is #3466A3. No word joiners or manual breaks are present.

The explanatory LibreOffice source revision is
`d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1`, not an exact-build attestation.
`sw/source/core/text/guess.cxx` finds the word boundary after consumed blanks;
`portxt.cxx` handles that boundary as case B2, preserving the preceding portion
instead of falling back to `BreakCut` at an empty line start.

Additional local controls vary the recorded narrow widths by ±0.1pt, use one to
four leading spaces split across equivalent XML spans, and check their painted
advances and line heights. These expectations derive from the recorded geometry;
they are not additional WASM observations. Failure tests cover input/output
limits, retained storage failure, cancellation, and synchronous serialization.
