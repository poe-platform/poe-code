These DOCX inputs contain ordinary uncompressed 24-bit BMP pictures. `body`,
`header`, and `footer` use an 80×40 bitmap; `bottom-up` and `top-down` use a
79×41 bitmap with three padding bytes per row and signed heights +41 and −41.
Every document places its picture in a 48×24 pt frame and has two body pages.
Unused styles and the redundant styles-with-effects part were removed to keep
the regression fast; picture bytes and document/story content are unchanged.

Recorded reference: @matbee/libreoffice-converter 2.7.2 (LibreOfficeDev
24.8.8.0.0 WASM) preserves the original BMP bytes in ODT with `image/bmp`.
The regression checks packaging, story ownership, geometry and page breaks;
it does not run a reference converter or test BMP decoding to PDF.
