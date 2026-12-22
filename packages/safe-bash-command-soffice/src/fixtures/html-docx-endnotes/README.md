These HTML inputs were converted to DOCX by `@matbee/libreoffice-converter`
2.7.2, wrapper revision `b72a3d584bc28c5111afafcf25def7a24fb5fcb0`.
`expected.json` records input and reference DOCX SHA-256 hashes, body paragraphs,
and each endnote's text and anchor position. Plain/pair references reuse prior
conversions with identical input bytes; the other controls were fresh conversions.

The source evidence archive SHA-256 is
`cc8e9a7205b5f90ba9f0a08c07788bb41814def02698663b10e5dfef448a5b68`.
Tests omit empty layout paragraphs and compare note bindings independently of
numeric DOCX IDs. Ordinary links must remain body content. Unknown note body
prefixes are outside this positive parity set. Tests do not invoke live WASM.
