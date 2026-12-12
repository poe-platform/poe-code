`adobe.jpg` and `rgb.jpg` are the original 200×100 four-quadrant artwork from the matched CMYK/RGB DOCX reproduction. Both are placed at 144×72 pt between “Before image” and “After image”.

`reference.png` records the RGB image samples from the CMYK document's lossless PDF produced by `@matbee/libreoffice-converter@2.7.2` (LibreOffice WASM 24.8.8.0.0). It is an exact pixel oracle; the reference Q90/Q10 RGB mean absolute errors were 2.00105/8.50803. No reference converter runs in tests.

`ordinary.jpg` is a constant 64×64 four-component JPEG without an Adobe marker. Its decoded CMYK samples are (85,170,255,153), so the independent RGB expectation is (68,34,0). It was made with image-ast's quality-100 CMYK encoder from constant RGB (51,102,153), then its Adobe APP14 marker was removed to exercise ordinary, non-inverted CMYK with nonzero black ink.
