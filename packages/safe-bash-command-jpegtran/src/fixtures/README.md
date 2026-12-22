# Recorded coefficient references

`partial-mcu-oriented.jpg`, `partial-mcu-rotated-reference.jpg` and
`partial-mcu-lossy-control.jpg` are the supplied synthetic fixtures. The partial
reference was recorded with libjpeg-turbo 2.1.5, `-copy all -rotate 90 -trim`.

The complete neighbor uses the same preparation pattern at 512×336:
`R=(7*x+3*y)%256`, `G=(2*x+11*y)%256`,
`B=((x//17+y//13)%2)*180+30`; Pillow RGB JPEG quality 88, subsampling 2,
sRGB ICC, EXIF Artist="Artist KEEP", Orientation=6 and a quality-85 JPEG thumbnail
bounded to 96×96. `complete-mcu-reference.jpg` was recorded with installed native
jpegtran using `-copy all -rotate 90 -perfect`.

`coefficients.json` records dimensions, component sampling and quantization-table
IDs, every natural-order DQT entry, and SHA-256 of each component's complete
natural-order coefficient array serialized as compact JSON. Coefficients are
ordered by visible block row, block column, then the 64 natural-order frequencies.
An independent C reader using libjpeg's `jpeg_read_coefficients` and
`access_virt_barray` recorded these values. Both produced outputs were also compared
with the native references coefficient by coefficient, including all DQT entries.
The quality-95 re-encode differs. Full ICC and EXIF payloads were compared byte for
byte. Tests use a separate code-string Huffman reader and these retained records;
they never execute native tools.
