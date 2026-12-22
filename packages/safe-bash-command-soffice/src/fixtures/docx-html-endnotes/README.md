These original DOCX inputs contain one or two endnotes. The diagnostic HTML
uses Writer's linked `sdendnoteanc`/`sdendnotesym` representation. Recorded
@matbee/libreoffice-converter 2.7.2 imports of that HTML to DOCX retained the
endnote kinds, exact note bodies, reference order, and ordinary body text in
`recorded.json`.

The HTML files are feasibility controls, not canonical LibreOffice exports.
That build's direct HTML export failed for both note inputs and plain controls
because its Forms/XForms service was unavailable. No CSS or layout parity is
claimed. Tests compare the linked structure and content without invoking WASM.

Source evidence archive SHA-256:
`1da3f2cfc82d1e08928f78807123f02910a6517a205ac4e6eb056dd52ae6c5b7`.
