These locally authored 4 × 3 image PDFs contain three rows of red, green, blue
and white CMYK swatches. `cmyk.pdf` uses Flate eight-bit samples;
`uncompressed.pdf` stores the same samples directly; `sixteen-bit.pdf` repeats
each sample byte; `decode-reversed.pdf` complements the samples and applies
`/Decode [1 0 1 0 1 0 1 0]`. `rgb.pdf` contains a separate RGB control chart.

Recorded with Poppler `pdfimages` 24.02 and 26.12, the CMYK fixtures' PNG and
default PPM RGB rows are `(237,28,36) (0,166,80) (46,49,146) (255,255,255)`.
TIFF and `-all` preserve the original CMYK ink channels. Tests use these recorded
pixels without running native tools.
