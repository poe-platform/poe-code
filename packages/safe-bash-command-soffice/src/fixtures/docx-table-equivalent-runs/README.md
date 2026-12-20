These glyph origins were recorded from `@matbee/libreoffice-converter` 2.7.2
(LibreOfficeDev 24.8.8 WASM, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0).
No reference executable runs in the tests.

The Arial, Times New Roman and Courier New 192/192.1 pt pairs differ only in
identically formatted XML run boundaries. Their recorded merged/split full pages
match at 144/288 DPI; the Arial-boundaries pair also matches at 720 DPI.
`reference.json` records `[character, font, size, RGB, x, y-from-top]` for every glyph.

The mixed pair keeps the recorded 12/8/12 pt changes and splits only within those
portions. `mixed.json` records `[character, size, x, y-from-top]`; tests compare
absolute positions and completed layout widths across each formatting transition.
The explanatory LibreOffice core revision is
d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1 (`itrform2.cxx` NewTextPortion,
`portxt.cxx` Paint, and `itrpaint.cxx` PaintLine); it is not an exact-build attestation.

The neighboring `docx-table-formatting-portions.json` records visible glyphs as
`[character, x, y-from-top]` and document XML from the same WASM converter. It
covers clean 12/8/12 pt transitions, explicit zero spacing/underline-none with
left/center/right alignment, and single-run controls. The mixed alignment XML
restores the recorded 12pt prefix/suffix around each single-run 8pt control.
