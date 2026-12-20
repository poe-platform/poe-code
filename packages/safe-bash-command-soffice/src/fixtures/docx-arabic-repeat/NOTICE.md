The archive contains 16 reduced DOCX inputs for the recorded Arabic,
Hebrew and Latin repetition controls: 1, 2, 3 and 5 repetitions, with Arial
Western and DejaVu Sans complex-script text at 12pt. Document XML, settings and
default styles are retained; unused package parts and named styles are omitted.
Both renderer outputs retain the exact original inputs’ coordinates. The test
keeps compact final-Latin coordinates from actual LibreOfficeDev 24.8.8.0.0
Emscripten output,
using @matbee/libreoffice-converter 2.7.2 (wrapper commit
b72a3d584bc28c5111afafcf25def7a24fb5fcb0). Tests do not run an oracle.

Only cumulative final-Latin placement in the ordinary RTL Arabic body is the
parity target. The one-repeat residual and unrelated Arabic painting differences
remain; LTR Arabic, Hebrew RTL and Latin-only RTL retain their recorded local
coordinates as diagnostic controls.

LibreOffice core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1 explains the completed
KernArray rounding in `fntcache.cxx`/`kernarray.hxx` and bidi transition widths in
`pormulti.cxx`; it is not an attestation of the exact embedded build commit.
