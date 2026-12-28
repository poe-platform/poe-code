# Recorded coefficient references

`small-axes.json` records libjpeg-turbo 2.1.5 (build 20240408) `jpegtran`
90°/180° rotations and horizontal flips with `-trim`, under both copy policies.
The 1×1, 8×17, 17×8 and 16×16 4:2:0 inputs use baseline or progressive coding
(progressive inputs have one-block restart intervals) and a deterministic RGB
pattern. Each includes a COM marker.
The `perfect` flags record whether native `-perfect` accepts that transform.
Native djpeg decoded every reference. Tests compare every visible coefficient,
quantization entry, sampling factor, metadata segment and decoded pixel without
running native tools. An axis smaller than one MCU is retained without mirroring;
the other axis is still transformed and trimmed when it contains complete MCUs.

`sequential-scans.json` records libjpeg-turbo 2.1.5 (build 20240408)
`jpegtran -copy all -rotate 90 -optimize` results for the reported 32×32
baseline 4:2:0 separate-component input and its interleaved neighbor (`-perfect`),
a 17×19 separate-component 4:2:0 image (`-trim`), and a 32×16 4:2:2 image
with mixed scans `0 1;2;` (`-perfect`). The latter two use cjpeg quality 90,
one-MCU restart intervals and pixels `(17*x + 11*y + 53*channel) % 256`.
Every native reference was decoded by djpeg. Tests compare every visible
coefficient, sampling factor and quantization entry with these compact references.

`grayscale-sampling.json` records libjpeg-turbo 2.1.5 (build 20240408)
`jpegtran -copy all -rotate 90 -perfect -optimize` results for the reported
32×32 grayscale input, a cjpeg quality-90 24×24 grayscale image with one-block
restart intervals and pixels `(17*x + 11*y) % 256`, and `progressive-gray.jpg`.
Changing only each input's SOF sampling byte to every legal pair from 1×1
through 4×4 produced identical native output bytes with normalized 1×1 sampling.
Native djpeg decoded every result. The records contain all coefficient digests,
dimensions and DQT entries; tests also cover exact block/allocation limits.

`flip-horizontal.json` records libjpeg-turbo 2.1.5 `-copy all -flip horizontal`
results with `-perfect` for aligned widths and `-trim` for partial widths.
The compact inputs were made with Pillow at quality 87: RGB channels are
`(17*x+3*y)%256`, `(7*x+13*y)%256`, `(19*x+11*y)%256`; grayscale is
`(17*x+13*y)%256`. Cases cover 4:2:0 aligned, right/bottom/both partial MCU
edges, height smaller than one MCU, grayscale and 4:2:2 sampling. Records
include every visible coefficient's digest, dimensions, sampling and DQT.
Native tools are used only when recording, never by tests or CI.

`small-trim.json` records libjpeg-turbo 2.1.5 (build 20240408)
`jpegtran -copy all -rotate 90 -trim` results for the reported 8×8 4:2:0
input, 1×1 4:2:0/4:2:2/4:4:4/grayscale, 17×9 4:2:0, and complete-row
16×16/17×16 neighbors. Generated inputs use cjpeg quality 90 and
`(17*x + 11*y + 53*channel) % 256`. The independent Huffman reader recorded
all visible coefficient digests, dimensions, sampling, and DQT entries from
native outputs, which were also decoded successfully by native djpeg.
Images shorter than one MCU row retain their dimensions after transposition;
their coefficients are transposed without mirroring.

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

`rotate-180.json` records native libjpeg-turbo 2.1.5 coefficient digests, sampling,
and DQT entries from `jpegtran -copy all -rotate 180` with `-perfect` or `-trim`.
It reuses the complete and partial fixtures above and embeds small cjpeg quality-90
inputs: 48×16 and 17×16 4:2:2, 13×21 grayscale, and 16×16 4:2:0.
Their RGB pattern is R=(7*x+3*y)%256, G=(2*x+11*y)%256,
B=((x//3+y//5)%2)*180+30. The independent Huffman reader in the test recorded
the native output digests. Native tools are only used to record fixtures.

The compact progressive fixtures use libjpeg-turbo 2.1.5. `progressive.jpg` is
16×16 RGB, quality 90, 4:2:0, with the standard progressive scan script;
`progressive-reference.jpg` is native `jpegtran -copy all -rotate 90 -perfect`.
`progressive-restart.jpg` losslessly rewrites that input using native
`jpegtran -copy all -progressive -restart 1B` and shares its rotation reference.

`progressive-gray.jpg` (24×32, grayscale) and `progressive-422.jpg` (48×16,
RGB 4:2:2) encode `(17*x + 11*y + 53*channel) % 256` using
`cjpeg -quality 90 -sample 1x1` or `-sample 2x1`, with
`-progressive -restart 1B`. Their `-reference.jpg` files are native
`jpegtran -copy all -rotate 90 -perfect` outputs. Tests compare every coefficient
through the independent reader's digests, every DQT entry, dimensions and sampling.
No test invokes native tools.

`progressive-partial.jpg` uses the same RGB pattern at 17×19 with default 4:2:0
sampling and no restart interval. Its reference uses `-rotate 90 -trim`, covering
visible noninterleaved block grids and removal of the incomplete bottom MCU row.

`copy-none.jpg` is a synthetic 64×64 baseline RGB input with a COM marker.
`copy-none-cmyk.jpg` is a Pillow quality-90 16×16 CMYK JPEG with Adobe APP14;
its channels are C=(17*x)%256, M=(13*y)%256, Y=(7*x+11*y)%256, K=(x+y)*5.
Their `-reference.jpg` files were recorded with libjpeg-turbo 2.1.5 using
`jpegtran -copy none -rotate 90 -perfect`. Coefficient tests compare every
component digest, DQT entry, dimension and sampling factor. Command tests also
cover APP/COM removal and retention of the Adobe color interpretation header.

`color-interpretation.json` records `jpegtran -copy none` rotations (90°/180°)
and horizontal flips with `-perfect`, using libjpeg-turbo 2.1.5 (build 20240408).
The first input is the supplied 64×64 JFIF/COM JPEG with RGB-letter component IDs;
its 90° decoded RGB SHA-256 is
`30d23bec50416d5083ce4bbc990c188e3819dcd192707e7d9ce9ff1ed40f287e`.
The ordinary YCbCr and Adobe CMYK inputs reuse `copy-none.jpg` and
`copy-none-cmyk.jpg`. The true RGB and grayscale controls were made from the
supplied image's djpeg PPM with cjpeg quality 90 (`-rgb` or `-grayscale`);
the RGB control's Adobe marker was removed, leaving no color marker.
The 16×16 YCCK control uses libjpeg quality 90 with CMYK input channels
`17*x`, `13*y`, `7*x+11*y`, `5*(x+y)` and `jpeg_set_colorspace(JCS_YCCK)`.
Records contain input bytes, dimensions, first pixel, and full decoded pixel
SHA-256 using Sharp 0.34.5/libvips 8.17.3. CMYK/YCCK controls decode in CMYK
throughout the pipeline, avoiding version-dependent default ICC conversion to
RGB. The other controls decode in sRGB. Tests decode in memory with Sharp and
never invoke native reference commands. The same records cover native/WASM
rotation and every TypeScript transform under both copy policies.
