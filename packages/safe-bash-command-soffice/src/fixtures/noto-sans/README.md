These public synthetic DOCX inputs and reference PDFs isolate explicit
Noto Sans regular selection: direct, inherited, 8pt, 12pt, 24pt, Arial control,
and a direct Arial override of inherited Noto Sans. The `noto-face-next-italic-*`
fixtures cover direct italic, inherited Normal-style italic, and an explicit
italic reset to regular at 12pt, preserving “HH ii MW 123”.

PDFs were recorded using actual LibreOffice WASM 24.8.8.0.0 through
`@matbee/libreoffice-converter@2.7.2`, wrapper revision
`b72a3d584bc28c5111afafcf25def7a24fb5fcb0`; reported LibreOffice source revision
`d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1`.
Tests compare glyph outlines, advances, positions, and font selection without
running a reference converter. Separate in-memory controls test line fitting
at adjacent twip widths and atomic publication failures.

The `noto-bold-*` inputs and PDFs from the same WASM reference cover direct
bold, inherited bold, and explicit bold reset. Tests compare real bold outlines,
advances, baseline and size on all four conversion routes, with separate
adjacent-twip wrapping and atomic publication failure checks.

The `noto-face-next-bolditalic-*` inputs and PDFs cover direct and inherited
bold-italic and an explicit reset to regular. The matching real face is
Noto Sans BoldItalic v2.015, from the archive pinned by that LibreOffice revision.
Tests compare every outline coordinate and the text metrics on all four routes.
