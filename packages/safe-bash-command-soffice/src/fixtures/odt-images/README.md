`rich.odt` is the supplied LibreOffice WASM DOCX-to-ODT roundtrip fixture with
`ROUNDTRIP marker` and an embedded red image. `wasm.pdf` is its supplied reference
conversion from `@matbee/libreoffice-converter@2.7.2`, git revision
`b72a3d584bc28c5111afafcf25def7a24fb5fcb0`, using the Node worker and the `pdf` output
format. The image frame is 0.5 × 0.5 inches (36 × 36 PDF points). The reference
also contains a header; header fidelity is outside the image regression.
