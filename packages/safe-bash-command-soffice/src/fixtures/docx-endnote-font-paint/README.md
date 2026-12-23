`mixed-wasm.json` records fresh PDF exports of both `mixedNote(false)` and
`mixedNote(true)` from `docx-endnote-font-paint.test.ts`, using actual
`@matbee/libreoffice-converter@2.7.2` (wrapper
`b72a3d584bc28c5111afafcf25def7a24fb5fcb0`, LibreOfficeDev 24.8.8.0.0 WASM).
The registry SHA-512 was verified, and every extracted runner file matched
the verified tarball. The record includes the WASM/data hashes and exact
generated input and exported PDF SHA-256 values. No live converter runs in tests.

The reduced `arial-t.docx` lacks `[Content_Types].xml` and `_rels/.rels`.
`packageParts` supplies only those two entries so WASM can open the generated
input. All six original parts remain byte-identical except the generated
`word/endnotes.xml`. Both test routes consume these same complete inputs;
the metadata leaves their glyphs and decorations unchanged. The original
incomplete generated input hashes were
`749c0269eb4182560fcb56ea801c18e21323ffd7a0323b5fe3471f71ece80eca`
(kerning disabled) and
`11eb815a861f441423deceeb9ebf1947315f79da98368c059450dba28b26c9c9`
(enabled).

WASM paints the final A at 148.6pt and V at 155.926pt without kerning, or
155.112pt with kerning: advances of 7.326pt and 6.512pt. Both existing
renderer routes already produce those pair advances. The previous assertions
expected kerned V origins of 155.101659pt (command) and 155.173047pt (sync),
implying pair advances of 6.520594pt and 6.520508pt. `previousAssertions`
retains those values and their source revision; they were renderer regression
measurements, not independently verified WASM measurements for this input.

Only the kerned V assertion now uses the measured WASM pair advance, with
the existing 0.0001pt tolerance. The absolute V residual is -0.018934766pt
for command and +0.052539pt for sync, exactly the respective preceding A
residual. `residualX` records renderer-minus-WASM origins for every note glyph
and both kerning settings. These residuals are evidence, not correction
offsets used by tests. Earlier script/tracking layout, the synchronous
shaped-route origins, highlights and decoration differences remain explicit;
this recording does not claim complete mixed-run layout parity.

`note` preserves the thirteen visible note glyphs, font names, sizes and
PDF-space baselines. WASM also emits two space glyphs for the underlined `tt`;
those decoration spaces are omitted from `note`, while all reference paint
paths are retained separately. Existing assertions continue to guard all
other origins, baselines, fonts, sizes, highlights and decoration lengths.
The original nine plain-font measurements in `wasm.json` are unchanged.
