Binary Word fixtures from Apache POI (Apache-2.0; see LICENSE and NOTICE):
https://github.com/apache/poi/tree/d0aa8ad5e18dbf1e08021267a460bc9ade83a971/test-data/document

- `simple.doc`: Word 97 OLE document. Native body: `This is a simple file created with Word 97-SR2.`
  SHA256: `4876e828e62d490fa188c7c4e47013e2e0dfdf02f5903dfd374bc0d2b2049ca1`
- `Word6.doc`: Word 6 OLE document.
  SHA256: `58ea3347378e85e7c8d19ad64e74ad533b2f51b30f047594b434f380712f8b50`
- `word2.doc`: Word 2 document, predating OLE storage.
  SHA256: `40df6a64d6d5280734ccb1ba639342c4e0ce144edb63dc25786dee5dc337ce97`

`legacy-text.doc` is a generated two-paragraph control exported as Word97 by
`@matbee/libreoffice-converter@2.7.2` (LibreOffice WASM). It contains `First line`
and `Second line`; the reference TXT is UTF-8 with BOM and one newline after
each paragraph. It exercises a Unicode CLX piece, while `simple.doc` exercises
compressed text. No LibreOffice runtime is used by the importer or tests.

`formatted.doc` was generated from a three-paragraph DOCX with LibreOffice
24.2.7.2 (Ubuntu 24.2.7-0ubuntu0.24.04.7), using `doc:MS Word 97`.
Its PDF was recorded by reopening the DOC with the same LibreOffice version.
`Inherited` inherits bold italic Liberation Serif, 18pt red, through two paragraph
styles; ` Reset` explicitly restores regular 12pt black in the same centered
paragraph, with 12pt before and 6pt after spacing. `Plain neighbor` uses Normal
(regular Liberation Serif, 12pt black). `Direct` uses direct bold italic, 16pt blue.
The tests compare these recorded properties and inspect editable output; they do
not execute LibreOffice.
