These compact records come from actual `@matbee/libreoffice-converter@2.7.2`
WASM exports (LibreOfficeDev 24.8.8.0.0, wrapper revision
`b72a3d584bc28c5111afafcf25def7a24fb5fcb0`). Tests use recorded results only.

`wasm.json` retains the XML fragments and every glyph's line, origin, font and
size for 12 literal/counted narrow/wide controls and 24 counted-space edge
controls, including plain and struck runs. Shared XML fragments are stored once.
`boundaries.json` records the original two-space, Courier word-joiner, NBSP and
narrow-NBSP controls. Layout assertions do not qualify strike painting.

LibreOffice `xmloff/source/text/txtparai.cxx` imports `text:s` as counted U+0020;
`sw/source/core/text/guess.cxx` and `portxt.cxx` separately consume blanks at
line breaks. The explanatory source revision is
`d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1`.
