Recorded actual `@matbee/libreoffice-converter@2.7.2` WASM exports, wrapper
revision `b72a3d584bc28c5111afafcf25def7a24fb5fcb0`, LibreOfficeDev 24.8.8.0.0
Emscripten. The 24 exact ODT inputs cover Arial, Times New Roman and Courier New
at 12pt, widths 31.9/32/32.1/40pt, with and without U+2060. Each repeats its
paragraph after a reset. `wasm.json` records input SHA-256 and visible lines.
All actual WASM and retained command exports succeeded with these lines.
Seven synchronous exports originally failed after a forced cut before a blank.

Writer `sw/source/core/text/guess.cxx`, `AdjustCutPos`, keeps explicit cut and
break positions while handling blanks separately. Explanatory source revision
`d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1` is source context, not attestation
of the WASM build. The retained renderer likewise keeps word source ranges.

The tests use these recordings without a live oracle. Additional repeated-word,
joined-group and formatting-boundary checks are source-preservation controls,
not new WASM measurements. These checks establish line membership and source
preservation; they do not claim full PDF byte or pixel parity. The synchronous
API exposes neither cancellation nor configurable byte limits; command tests
cover those controls through the API that supports them.
