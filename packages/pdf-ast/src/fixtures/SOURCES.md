# PDF.js soft-mask regression fixtures

Unmodified files from Mozilla PDF.js revision
`91041fb94d6744bc2a5bccd9aad28d617faa8195`, `test/pdfs/`, registered as
equality cases in `test/test_manifest.json`. Copyright Mozilla Foundation,
Apache-2.0; see `../../licenses/PDFJS-APACHE-2.0.txt`.

| Local file | Upstream file | SHA-256 |
| --- | --- | --- |
| pdfjs-smask_alpha_oob.pdf | smask_alpha_oob.pdf | 38472de8c3e42b94859deae76931fa232b85ba7b86f23d18ccaadb907d697832 |
| pdfjs-smask_alpha_oob_transfer.pdf | smask_alpha_oob_transfer.pdf | 90b1909aa674c400c76dae0e265e89a83bebc77da4a875a8137c58c7a35a49ec |
| pdfjs-smask_alpha_bc.pdf | smask_alpha_bc.pdf | fda2a361be849a4b4d95120c8a87208f3d68b06d92fa2293e4dcb96e052d1e34 |
| pdfjs-smask_luminosity_oob_transfer.pdf | smask_luminosity_oob_transfer.pdf | c691fb3206b5163d0af4d02a1471c0e96f78d9f63804d8ba85867dbdc1c0e740 |

`../render/soft-mask.test.ts` checks the original files at 150px long edge
or smaller. Independent PDF.js 6.3.289 and SVG/librsvg comparisons use 600px.

# PDF.js transparency-group regression fixtures

Unmodified equality fixtures from the same Mozilla PDF.js revision and license:

| Local file | Upstream file | SHA-256 |
| --- | --- | --- |
| pdfjs-transparency_group.pdf | transparency_group.pdf | 029dd50635adee0711836095b76aab62226ca8731f6642a9454b25e2668226dd |
| pdfjs-bug1873345.pdf | bug1873345.pdf | 7c7df480e9f1a2618f5dcb44bb21786ca4ce3e6fd59c13d19772a72f47a4cec8 |

`../render/transparency-group.test.ts` ports the overlap and multiply-highlight
checks using independently rendered PDF.js 6.3.289 pixel samples at 150px long
edge. Local memory-only cases cover group opacity, blend resets, masks, nested
groups, transparent backgrounds, and the direct-paint stroke-alpha behavior
described by PDF.js `beginGroup`. Poppler and PDFium provide additional reference
renders; their stroke-alpha behavior differs from PDF.js on the direct path.
For outer-opacity groups, the intermediate-surface behavior follows PDF.js,
including its documented limitation for full non-isolated backdrop compositing.

# PDF.js visible-page regression fixture

`pdfjs-bug852992-reduced.pdf` is unchanged `test/pdfs/bug852992_reduced.pdf`
from the same Mozilla PDF.js revision (Apache-2.0), SHA-256
`385640f3ef3a84d460b2393deaa3b3582babfd22de92258a806537d224d31add`.
Its negative MediaBox origin and soft masks are covered by
`../render/media-box-origin.test.ts`, using independent PDF.js reference pixels.

`pdfjs-issue13520.pdf` is unchanged `test/pdfs/issue13520.pdf` from the same
Mozilla PDF.js revision (Apache-2.0), SHA-256
`2716c9b9e7f828b03f7bd79ad5d5b77b57e29869c16cf98813ee1397aacfe399`.
`../render/crop-box.test.ts` checks its visible artwork dimensions at 75px long
edge; independent visual comparisons use 600px. The memory-only rectangle cases
follow `Page.getBoundingBox` and `Page.view`: normalize CropBox, intersect it with
MediaBox, and fall back to MediaBox for empty or invalid bounds.

# qpdf regression fixtures

Unmodified files from https://github.com/qpdf/qpdf, revision
`4eba95899886e851cc41d76886483b347612f2a8`, directory `qpdf/qtest/qpdf/`:

| Local file | Upstream file | SHA-256 |
| --- | --- | --- |
| qpdf-shared-images.pdf | shared-images.pdf | 0626ae028f41391b85b6d2e938e5409d28c99c88a597c1daf50fed40377a9edb |
| qpdf-form-xobjects-no-resources.pdf | form-xobjects-no-resources.pdf | b82d2a47971d4ef38291be643571c1dd44038db0829ee475069959e975f24df1 |

Copyright (c) 2005-2021 Jay Berkenbilt, 2022-2026 Jay Berkenbilt and Manfred Holger.
Licensed under Apache-2.0. The license text is in
`../../licenses/PDFJS-APACHE-2.0.txt`.

`qpdf-nontrivial-crypt-filter-decrypted.pdf` is the unmodified
`qpdf/qtest/qpdf/nontrivial-crypt-filter-decrypted.pdf` from qpdf revision
`534fa9a3c02378ea4725d9361dde16bf3d3d3d32`, under the same license. SHA-256:
`147af0a76220416b756ad2b73cd474c73e8e0510465aeface23670c2f71ea339`.
The pdftotext annotation fallback regression compares word, line, and block
bounds with Poppler 26.08, including explicit-font and no-annotation controls.

The shared-page selection case follows `qpdf/qtest/merge-and-split.test`.
The redaction case extends the fixture to ensure an unused shared resource
cannot preserve a removed image. PyMuPDF independently reports six image
placements in the nested-Form fixture; Poppler renders identical pixels before
and after resource cleanup.


# Image codec fixtures

`pdfjs-jbig2-symbol-offset.pdf` and `pdfjs-jp2-resetprob.pdf` are unmodified
`test/pdfs/jbig2_symbol_offset.pdf` and `test/pdfs/jp2k-resetprob.pdf` from
Mozilla PDF.js tag `v4.1.392`. They exercise JBIG2 symbol offsets and JPEG 2000
arithmetic probability resets. Source: https://github.com/mozilla/pdf.js/tree/v4.1.392/test/pdfs
Mozilla Foundation, Apache-2.0; see `../../licenses/PDFJS-APACHE-2.0.txt`.
Expected RGBA hashes in `../extract/pdfjs-codecs.test.ts` and
`../extract/image-extraction-codecs.test.ts` were independently
obtained with PyMuPDF 1.28.2; no PyMuPDF source or tests are included.

The other fixtures were created for this repository (MIT) with Pillow 12.3.0,
OpenJPEG through Pillow, libtiff through Pillow, and jbig2enc 0.32:

- RGB: an 8x6 image, pixel `(x,y) = (31*x,47*y,19*(x+y))`, losslessly saved
  as JP2 and raw J2K with two resolution levels. The tiled JP2 uses one
  resolution level and 4x3 tiles. Gray is Pillow's RGB-to-L conversion.
- `jbig2-source.png`: 64x32 bi-level source, white background; black inclusive
  rectangles `(4,3,21,13)` and `(40,16,60,29)` and Pillow default text `PDF`
  at `(24,1)`. The PNG preserves exact source pixels independently of fonts.
- `jbig2-generic.jb2`: `jbig2 jbig2-source.png` output. The stream uses `-p`.
- Symbol fixture pair: `jbig2 -s -p -b jbig2-symbols jbig2-source.png`.
  This mode is lossy, so its expected hash is the independent PyMuPDF decode,
  not the original source hash.
- MMR stream: libtiff Group 4 strips of the source with TIFF pixel polarity
  normalized to JBIG2; wrapped in a page-information segment (64x32), an
  immediate generic region with the MMR flag, and an end-page segment.

| File | SHA-256 |
| --- | --- |
| rgb-lossless.jp2 | 8007ed51b33d34850f1b75033d7810e0889b85258c32ece0962a331cb59f881c |
| rgb-lossless.j2k | 7b5ed2d0b120684e11c5667c355ba06214229cc13a32daca88747c2792d8e9a7 |
| rgb-tiled.jp2 | 09717244041f758f671fbdceebc9d1f6246f1ea53b92ad22c468b1a5b37eb1f8 |
| gray-lossless.jp2 | 5c609a301dc32df2dfef10fe73f074bf36ee0b25e87baf60a5d8aa4baa8485bb |
| jbig2-source.png | 986e8ee53675e9297b5f97459712dc1a85235dd3d4a7c137c4fad63901741d05 |
| jbig2-generic.jb2 | be33156b1fce7034cfa4ac9db0b5bc12600d4b2179e4f3fa8a973af03dc0e402 |
| jbig2-generic-stream.bin | 048e906fd209816b4484e7c1d22a60d92045ac7183b77efe835b38f1e4770ba5 |
| jbig2-mmr-stream.bin | 63eb03f835aa33c0c560935ccc68eaac9be5b2c84f07cb614ad7f7b5937799ae |
| jbig2-symbols.0000 | 156d05fb5e2cfaf934da61ad3828c0daa91cae0d06c83ad9947b3ced607d713a |
| jbig2-symbols.sym | c5a44d1bfee9701803a9b3dfeb8cd2a9d2c4ca474c7da4c99ffb55a7d587d1d4 |
| pdfjs-jbig2-symbol-offset.pdf | 305b71c67829ef0bb8bddab9fa3ee763dcecd173f5fd996740d17212888fa97d |
| pdfjs-jp2-resetprob.pdf | 582da92f1cad4fa47639e5df5c29ebba6e4ae432ba5e9283297ee6e5e88d7efa |

# JPEG qualification fixtures

`pdfjs-cmykjpeg.pdf` is the unmodified Mozilla PDF.js `test/pdfs/cmykjpeg.pdf`
from revision `91041fb94d6744bc2a5bccd9aad28d617faa8195` (Apache-2.0).
The test ports `api_spec.js` issue 4888's 90,000 RGB-sample expectation.
`pdfjs-cmykjpeg.rgb` is the independent MuPDF RGB decode of its image.
PDF.js and MuPDF use different CMYK profiles, so the comparison uses a bounded
mean channel error rather than asserting identical RGB values.

`pdfjs-cmykjpeg-poppler.png` and `pdfjs-cmykjpeg-poppler-page.png` are
Poppler 26.09.0 outputs from the same PDF, generated with `pdfimages -png`
and `pdftoppm -f 1 -l 1 -r 24 -png -singlefile`, respectively. Extraction
checks allow at most two channel levels of JPEG decoder rounding, with mean
RGBA error below 0.1. Page checks cover the reported color patch and aggregate
error separately because page resampling differs from Splash.

The `jpeg-{RGB,L,CMYK}-{0,1}-0-17.jpg` files are original MIT fixtures made with
Pillow 12.3.0/libjpeg: 17x13 RGB pixels `(11*x,17*y,9*(x+y))`, converted to the
named mode, quality 91, subsampling 0; the second field enables progressive
encoding. `.rgba` files are independently decoded Pillow RGBA bytes.
`jpeg-rgb-direct.jpg` uses the same RGB image and `keep_rgb=True`;
`jpeg-ycbcr-direct.rgba` contains libjpeg's native YCbCr output of the RGB
baseline fixture (`draft("YCbCr", size)`), packed as three channels plus alpha
255, to test PDF `/ColorTransform 0` without deriving the oracle from our decoder.

| File | SHA-256 |
| --- | --- |
| jpeg-CMYK-0-0-17.jpg | 48fce7b4d5696cac8fe32841ad7611d6243accc55ca33ccac84385c817960245 |
| jpeg-CMYK-0-0-17.rgba | 0381a7e592ed339b2c9915365982675a816eace3d96c83d69cd3e71bbf9f5d33 |
| jpeg-CMYK-1-0-17.jpg | 559cd8be845379dba644ee6cd0d209c777d1b619fac6ea36fddd648f7a8fb49a |
| jpeg-CMYK-1-0-17.rgba | 0381a7e592ed339b2c9915365982675a816eace3d96c83d69cd3e71bbf9f5d33 |
| jpeg-L-0-0-17.jpg | d678196aba584d6a07f20c2050148f553ecea8639c0e960cc92bdc636424a195 |
| jpeg-L-0-0-17.rgba | 6a979bf661172135d994a0236651b9c80d66bdb580fbb5bbcf4efec0454dc1c5 |
| jpeg-L-1-0-17.jpg | 5318bca3865d1bb5cefd545173d93aa19734c5ab9f9e8c102d1b98949b09cf0b |
| jpeg-L-1-0-17.rgba | 6a979bf661172135d994a0236651b9c80d66bdb580fbb5bbcf4efec0454dc1c5 |
| jpeg-RGB-0-0-17.jpg | 364c3059bcfd64fde00333b17e131817880158141ef1c30a44e2203bb7090177 |
| jpeg-RGB-0-0-17.rgba | bb9c0e78a0bc5efcc91b38178c64abf7e34900f1aac1aece0fb9aa79c1a50c2c |
| jpeg-RGB-1-0-17.jpg | 9320779c756a3db133d8f083509d0be275e6602b9288d230b9b88750a128edd0 |
| jpeg-RGB-1-0-17.rgba | bb9c0e78a0bc5efcc91b38178c64abf7e34900f1aac1aece0fb9aa79c1a50c2c |
| jpeg-rgb-direct.jpg | 7663d8c5399f153ed631f8ebd6de254e0d4ec5f0e27349ffa3d07a0139a68fdd |
| jpeg-rgb-direct.rgba | 0381a7e592ed339b2c9915365982675a816eace3d96c83d69cd3e71bbf9f5d33 |
| jpeg-ycbcr-direct.rgba | a843d72d532c0b1cf02650918bcd28caf28c18193462f3cf06fbcc6bfa1430b0 |
| pdfjs-cmykjpeg.pdf | 659d6b19912f63db988b0b26b9bde0e6d8100667ef162051a4a84ea8e5b90272 |
| pdfjs-cmykjpeg.rgb | 9fe691d42ce6eb4fd1bacbe6145392ce53daa73eed44f86be04e50901eb6740c |

# Embedded CFF font regressions

The following files are unmodified Mozilla PDF.js `test/pdfs` fixtures at revision
`91041fb94d6744bc2a5bccd9aad28d617faa8195` (Apache-2.0):
`cid_cff.pdf`, `cff_bluescale_small_zones.pdf`, and `text_clip_cff_cid.pdf`,
prefixed locally with `pdfjs-`. They exercise CID CFF programs, FD dictionaries,
fonts without usable ToUnicode mappings, and glyph clipping. The CFF tests
validate font decoding/geometry; text clipping is qualified separately.

| File | SHA-256 |
| --- | --- |
| pdfjs-cid_cff.pdf | d894d356411217414fd9040d3d038612e1f4a1598936b2385a76458dd6d64d38 |
| pdfjs-cff_bluescale_small_zones.pdf | 82eb3d45411342f622e5a785280821abdadefaade3a3789f2906bda2b22a5d8f |
| pdfjs-text_clip_cff_cid.pdf | 81aaf48f55c659d29d7a533cd913bd9d028ffad183b46580a2122eebe5187506 |

# FlateDecode recovery streams

`pdfjs-flate-*.bin` contains the original compressed bytes extracted with pypdf
from the indicated PDF.js `test/pdfs` file and indirect object, at revision
`91041fb94d6744bc2a5bccd9aad28d617faa8195` (Apache-2.0). No font or stream bytes
were repaired. Expected decoded lengths and SHA-256 values in the test were
computed independently using that checkout's `FlateStream`, not pdf-ast.
`issue11651.pdf` objects 8/10 exercise bad checksums and invalid backreferences;
`issue3885.pdf` object 12 is truncated; `bug1050040.pdf` object 2 has a bad checksum.

| File | Compressed SHA-256 |
| --- | --- |
| pdfjs-flate-issue11651.pdf-8.bin | f6d5affeefe60debabb9c08b127fb6b2639a8a3b3c613097895826146e2de36c |
| pdfjs-flate-issue11651.pdf-10.bin | c62db31061a61e6b273989413e2b1a932f527e5d38a5e66cbee7d75e7a16da80 |
| pdfjs-flate-issue3885.pdf-12.bin | 90a50754c0c2216bf3a2b2d3e69691cdd777203b5611e35fc6a9da701da40382 |
| pdfjs-flate-bug1050040.pdf-2.bin | 8720aad581e3839f8edee2fe970d377a24081898114b85e1c9849f3bf78bccc0 |

## PDF.js standard security fixtures

Pinned upstream revision: `91041fb94d6744bc2a5bccd9aad28d617faa8195`.
The following unchanged files come from `test/pdfs/` (Mozilla Foundation,
Apache-2.0). Each also passed the upstream test manifest MD5 check during the
corpus audit.

| Local file | Upstream file | SHA-256 |
| --- | --- | --- |
| `pdfjs-empty_protected.pdf` | `empty_protected.pdf` | `69556af04215faec7da3e93e823c64f1b74679e52fd10379176f0e0462dd4b6c` |
| `pdfjs-issue6010_1.pdf` | `issue6010_1.pdf` | `d7fd95e016b7d43bc9eed1041b0cdd6ee00e3dd902e50d0307b0a428782c543c` |
| `pdfjs-issue6010_2.pdf` | `issue6010_2.pdf` | `53008dd89a45e313112ad6c6f17ade3e5c8f33f3106028a4e5b61f570b270ce9` |
| `pdfjs-saslprep-r6.pdf` | `saslprep-r6.pdf` | `e570bea23d5e1b8a796ffc3701920f04fc114543b4b25e8f03bd913ca47f1da9` |
| `pdfjs-issue19484_1.pdf` | `issue19484_1.pdf` | `0f020604762fe289eaed602bfb5f4e3d921fb04ffc0fd61ec5423933a03f1948` |
| `pdfjs-issue19484_2.pdf` | `issue19484_2.pdf` | `247215f0ca711ec552289c3076cc7ee38f117c3e0d9c83bfc136ff99f2627216` |

`pdfjs-security-vectors.json` adapts nine dictionaries and two file identifiers
from `test/unit/crypto_spec.js` at that revision. Binary strings are represented
as hexadecimal, names as `{name: ...}`, and numbers are unchanged. The 23
authentication cases in `cos/pdfjs-security.test.ts` are ported from that suite.
The remaining tests exercise the local COS/parser integration.

`pypdf-r5-saslprep.pdf` was generated with pypdf 6.19.0 `PdfWriter.encrypt`
using `algorithm="AES-256-R5"`, user password `SªSL\u00adprep`, and owner password
`owner`. Its one-page text/rectangle source was generated with ReportLab. It
reproduces pypdf's R5 SASLprep password encoding, which PDF.js's raw R5 candidate
alone does not authenticate. SHA-256: `3947c5fe9ef65513fc507f1f9aeab885e6972693f0bf8fbdbbfac8a7afb376d4`.

`pdfjs-bug1782186.pdf` is the unchanged `test/pdfs/bug1782186.pdf` from the
same pinned PDF.js revision (Apache-2.0). Its password is `Hello`; unused empty
indirect objects exercise eager COS recovery. SHA-256:
`4c021f37d739c8231cecab5ddd1a93db692f7ba81026315ae1ca39b9b710e86e`.

`pdfjs-issue15893_reduced.pdf` is unchanged from `test/pdfs/issue15893_reduced.pdf`
at the same PDF.js revision (Apache-2.0). Its password is `test`. The plaintext
revision followed by an encrypted revision and broken xref offsets exercises
trailer discovery before decryption. SHA-256:
`3c2815853e6fe5c34feb76bb14402cbc46bbd484ecd57b672fc03577d0458ee8`.

`pdfjs-issue18986.pdf` is the unchanged PDF.js `test/pdfs/issue18986.pdf` at the
same pinned revision (Apache-2.0). Its damaged XRef stream exercises validation
followed by full-file recovery of its one blank page. SHA-256:
`38caddee94f73206adf4a329e17f7631a3aeb0d8d169fc7be4e34412c09600e2`.

`pdfjs-issue9418.pdf` is the unchanged PDF.js `test/pdfs/issue9418.pdf` at the
same pinned revision (Apache-2.0). Its damaged uncompressed xref entries require
full-file recovery; pinned PDF.js independently recovers its one-page catalog.
SHA-256: `bc0d5ec68433277d36aea4d80c3f8a97a85672b3ded52696118f69623f9a5114`.

`pdfjs-issue2948.pdf` is the unchanged PDF.js `test/pdfs/issue2948.pdf` at the
same pinned revision (Apache-2.0). Its PatternType 2 rainbow uses a Type 4 mesh
shading stream. SHA-256:
`ca52f1602d984cb7a0db562ea1217d879cde4fef402a9564152cab15f6546d5b`.

`pdfjs-issue13372.pdf` is the unchanged PDF.js `test/pdfs/issue13372.pdf` at
revision `91041fb94d6744bc2a5bccd9aad28d617faa8195` (Apache-2.0). Its upstream
equality test paints a CCITT stencil with an axial shading pattern. Manifest MD5:
`0bc5329623fd554174c5e7653f904e28`. SHA-256:
`2ed729efdc6a2f4454b9a468988798c556a88fa9b47507f6d3e357e4963df661`.

`pdfjs-issue11549_reduced.pdf` is the unchanged PDF.js equality fixture
`test/pdfs/issue11549_reduced.pdf` at the same revision (Apache-2.0). Font
dictionaries contain stray `MS` tokens after unescaped names; its ToUnicode
stream is also truncated. PDF.js ignores the broken map and renders embedded
glyphs, but cannot extract the displayed English text. Manifest MD5:
`a1ea636f413e02e10dbdf379ab4a99ae`. SHA-256:
`13ba78671c0ceaaffb10878e6c153c18924db5afcd54cc7f038eb85fb10e28b1`.

`pdfjs-issue17069.pdf` is the unchanged PDF.js `test/pdfs/issue17069.pdf` at
revision `91041fb94d6744bc2a5bccd9aad28d617faa8195` (Apache-2.0), equality test
with annotations enabled. Its simple Calibri font has single-byte text and
mapping entries despite a two-byte ToUnicode codespace. Manifest MD5:
`e44a3920c83d8e7be112c52da4db8e57`. SHA-256:
`338fa82e5d4ee20033967eafb229d3b64a38edd0465421592800165b94003dac`.

`pdfjs-clippath.pdf` is the unchanged PDF.js `test/pdfs/clippath.pdf` at the
same revision (Apache-2.0). It sets clipping before constructing the path and
then paints a rectangle; `test/unit/api_spec.js` asserts the exact rendered
pixel counts. Manifest MD5: `7ab95c0f106dccd90d6569f241fe8771`. SHA-256:
`cbcbf53e8109ed56f9a3fbc696081455c8a5d32cc5cff4e741e85250788dcbff`.

`pdfium-agg-cubic-vectors.json` contains six curve inputs and points emitted by
the unchanged `curve4_div` implementation from PDFium revision
`a84323421e94f484faca52dd9d027934eba42ab8`, `third_party/agg23/agg_curves.cpp`.
The native comparison uses a minimal vector-storage adapter and float inputs;
expectations allow rounding differences from TypeScript's double precision.
Cases cover collinear reversals, loops, coincident endpoints/control points,
and zero-length curves. See `../../licenses/AGG-2.3.txt` and the package notices.

`pdfium-agg-stroke-vectors.json` contains nine cap/join inputs and native output
contours from unchanged `agg_math_stroke.h` and `agg_math.h` at the same PDFium
revision. Minimal support headers provide the vertex structure and math macros;
the harness assembles the contours in `agg_vcgen_stroke.cpp` traversal order.
Cases cover closed miter/round/bevel joins, acute miter limits, round/square caps,
nearly collinear edges and reversals. Four-decimal comparisons allow native
float versus TypeScript double precision differences. The same AGG terms apply.
`pdfjs-calgray.pdf` is the unchanged PDF.js equality fixture `test/pdfs/calgray.pdf`
from revision `91041fb94d6744bc2a5bccd9aad28d617faa8195` (Apache-2.0).
Its calibrated gray ramps cover gamma and white-point conversion. Manifest MD5:
`ee784999bfa1ed373f55cdabbb580df1`. SHA-256:
`5521110fbe2a8cf1d299b3a9d9a03d0db928de7addfa2ea50e32fb440575fc12`.

`pdfjs-calgray-poppler-page.png`, `pdfjs-calgray-poppler-page2.png`, and
`pdfjs-calgray-poppler-page3.png` are native Poppler 26.09.0 renders of
pages 1–3, generated with `pdftoppm -f PAGE -l PAGE -r 24 -png -singlefile
pdfjs-calgray.pdf OUTPUT`. Command tests compare all 20 patch interiors per
page in both buffered and retained rendering, covering gamma and black point.

`pdfjs-coons-allflags-withfunction.pdf` is the unchanged PDF.js equality fixture
`test/pdfs/coons-allflags-withfunction.pdf` (issue4227) at revision
`91041fb94d6744bc2a5bccd9aad28d617faa8195` (Apache-2.0). It covers curved
patch control points, reuse flags 1–3, and a color function. SHA-256:
`8651b10026886ec8e4dd8cad4b13b966aed6fe27bbcc34f8fe4931f0b0efe1ff`.

`pdfjs-tensor-allflags-withfunction.pdf` is the unchanged PDF.js equality fixture
`test/pdfs/tensor-allflags-withfunction.pdf` (issue6305-part-1) at revision
`91041fb94d6744bc2a5bccd9aad28d617faa8195` (Apache-2.0). It covers curved
patch control points, reuse flags 1–3, and a color function. SHA-256:
`d0167f51046dc315aeb6be6c48ae874c776f532cbc1b8f4d64efd6ad1215f480`.

`pdfjs-function_based_shading.pdf` is the unchanged PDF.js equality fixture
`test/pdfs/function_based_shading.pdf` at revision
`91041fb94d6744bc2a5bccd9aad28d617faa8195` (Apache-2.0). Its fourth panel
combines a function Matrix with a BBox in shading coordinates. SHA-256:
`21a0d4951f2d45f86d90dd9bac824805b54b2bd2fefe6efad763d227d484ed64`.

`pdfjs-xobject-image.pdf` is unchanged from PDF.js
`test/pdfs/xobject-image.pdf` at revision
`91041fb94d6744bc2a5bccd9aad28d617faa8195` (Apache-2.0). Its content stream
declares Length 14 although additional matrix and image operators follow.
SHA-256: `9bd4a6f17bac7b6d218ae0f8d28ea80f7025948499fa3686e46d6950cac6ab9a`.

`pdfjs-Type3WordSpacing.pdf` is unchanged from PDF.js
`test/pdfs/Type3WordSpacing.pdf` at revision
`91041fb94d6744bc2a5bccd9aad28d617faa8195` (Apache-2.0). Six text lines
exercise word spacing with a Type 3 width table that omits the space glyph.
SHA-256: `8ac40dc49d40af8b5a50b442ced56b8db962c961a779a0284cd3a6207adc0bb7`.

# Apache PDFBox pattern regressions

Unmodified fixtures used by `pdfbox/src/test/java/org/apache/pdfbox/rendering/TestQuality.java`
at revision `c4d556abc9d5f0cbc486d459c84682321dd38ff4`. Each download was
verified against the SHA-512 declared in the upstream `pdfbox/pom.xml`.
Local tests retain the upstream page, 100 dpi resolution, pixel coordinates, and assertions.

| Local file | Upstream URL | SHA-256 |
| --- | --- | --- |
| pdfbox-6077-example.pdf | https://issues.apache.org/jira/secure/attachment/13078553/example.pdf | 120d090e9f037483c0702477537cd2814f66e7ce5aaea33e190bfdc10973a4cc |
| pdfbox-5842-reduced.pdf | https://issues.apache.org/jira/secure/attachment/13078557/PDFBOX-5842-reduced.pdf | 8ff30cecefc29ae0a6603178c14eb1961b14a3139dd4fb56fa41b4170a4248e6 |
| pdfbox-5403-bad-rendering.pdf | https://issues.apache.org/jira/secure/attachment/13041734/bad+rendering.pdf | c5f06f8157a5ee796d44b2900cbd71fafa4d0c0f06806536af3b0f8a6b980a01 |
| pdfbox-5250-pattern-reduced3.pdf | https://issues.apache.org/jira/secure/attachment/13073765/PDFBOX-5250-pattern-reduced3.pdf | 700aabf396a4cacae2e483b1bc933b1f6a648487bd4fa915fbb09f869a73863d |

The unit tests render only the original sampled pixel at 100 dpi, retaining the
original full-page coordinate mapping. Full-page renders also passed the same
assertions before this optimization.

`pdfjs-pattern_text_embedded_font.pdf` is unchanged `test/pdfs/pattern_text_embedded_font.pdf`
from Mozilla PDF.js revision `91041fb94d6744bc2a5bccd9aad28d617faa8195`
(Apache-2.0), SHA-256 `0d87537cfba850b7501db8010801bebe62b9cc19776ae387f9dafc61e00b1699`.
It covers checkerboard tiling and axial shading inside embedded glyphs.

# DeviceCMYK graphics state

`device-cmyk.pdf` is a locally authored, uncompressed 300 × 40 point PDF under
this package's MIT license. Its labeled content stream paints paired fill/stroke
swatches for red, zero ink, process/rich black, mixed ink, independent colors,
`q`/`Q` restoration, and transitions between DeviceCMYK, DeviceRGB and DeviceGray.
TypeScript, native Rust and Wasm command regressions share these bytes and use
pdf-ast's existing PDF.js conversion values, rather than a device-specific
PDFium or Poppler profile.

`vertical-cid.pdf` is the unchanged `test/pdfs/pattern_text_rotated_fallback_glyphs.pdf`
from Mozilla PDF.js revision `9e2f31c8438ce32e38c4ef686c4698778315e708`
(Apache-2.0), SHA-256 `e51c73c89e82e0f715a6404d783809d2c459bd75cc1885c5b1974955a78ad1bf`.
It covers four UniJIS-UTF16-V columns with differing default horizontal widths.

## Mixed-font table of contents

`pdfjs-basicapi.pdf` is the unmodified Mozilla PDF.js `basicapi.pdf` fixture at
revision `9e2f31c8438ce32e38c4ef686c4698778315e708` (Apache-2.0):
https://raw.githubusercontent.com/mozilla/pdf.js/9e2f31c8438ce32e38c4ef686c4698778315e708/test/pdfs/basicapi.pdf

SHA256: `925853d98d67d5dae7473c635f932958e1695ce1029d23b2ecd2531cb65f1f14`.
The TCPDF document covers DejaVuSans headings followed by Courier dotted leaders,
internal page links and nested outlines in HTML/XML extraction.

## Logical column bands

`pdfbox-poems-beads-cropbox.pdf` is the unmodified Apache PDFBox fixture
`pdfbox/src/test/resources/input/PDFBOX-3110-poems-beads-cropbox.pdf` at revision
`289a0b2c5bb15f5657ec8caa12da34532bf72cb9` (Apache-2.0):
https://raw.githubusercontent.com/apache/pdfbox/289a0b2c5bb15f5657ec8caa12da34532bf72cb9/pdfbox/src/test/resources/input/PDFBOX-3110-poems-beads-cropbox.pdf
SHA-256: `bc24610183079923dcb7a292167b7eed96aecf3c6a8a91bd254a526b553ede50`.
It covers paired multiline stanzas separated by blank horizontal bands, followed
by full-width prose and a final stanza pair. Native Poppler reads each pair
left-to-right before moving to the next band, including without article beads.

`pdfjs-chrome-text-selection-markedContent.pdf` is the unmodified Mozilla PDF.js
`test/pdfs/chrome-text-selection-markedContent.pdf` at revision
`9e2f31c8438ce32e38c4ef686c4698778315e708` (Apache-2.0):
https://raw.githubusercontent.com/mozilla/pdf.js/9e2f31c8438ce32e38c4ef686c4698778315e708/test/pdfs/chrome-text-selection-markedContent.pdf
SHA-256: `256551a6dabf4ae27b603a820bc58a15fa082919b023c7a181b491b92ef05b44`.
It covers two continuous prose columns with ordinary paragraph gaps and a
financial table sidebar on an asymmetric report page.

## Text state before text objects

`pdfjs-simpletype3font.pdf` is the unmodified Mozilla PDF.js
`test/pdfs/simpletype3font.pdf` at revision
`9e2f31c8438ce32e38c4ef686c4698778315e708` (Apache-2.0):
https://raw.githubusercontent.com/mozilla/pdf.js/9e2f31c8438ce32e38c4ef686c4698778315e708/test/pdfs/simpletype3font.pdf
SHA-256: `a5697cbc51c19816944658b91e3a41f86e98ae63fbd1007798994b073385aef1`.
It selects a Type3 font before `BT` and paints alternating squares and triangles.

`opf-web-capture.pdf` is the unmodified Open Preservation Foundation web capture
from the Open Preservation format corpus at revision
`366f068cec399d0cdfd61fa473de3ab6dc858098`:
https://raw.githubusercontent.com/openpreserve/format-corpus/366f068cec399d0cdfd61fa473de3ab6dc858098/pdfCabinetOfHorrors/webCapture.pdf
SHA-256: `8211e0a66a54cab73fdb63733ac28556893a0ba77b60c5d75914b87e0e9afd4d`.
It covers a multiline banner above article columns and pagination above a
separate set of footer columns.

`word-summation.pdf` is the unmodified Mozilla PDF.js fixture
`test/pdfs/bug1937438_from_word.pdf` at revision
`9e2f31c8438ce32e38c4ef686c4698778315e708`:
https://raw.githubusercontent.com/mozilla/pdf.js/9e2f31c8438ce32e38c4ef686c4698778315e708/test/pdfs/bug1937438_from_word.pdf
SHA-256: `e03f741a8d0f6b6bbc811b39616f28d09ffb5098ab0f9ea89a0dfbd3f22e51b9`.
It covers the reading order of a summation's limits and adjacent fraction.

`capstone-report.pdf` is the unmodified Word/Quartz report in the Open Preservation
format corpus at revision `366f068cec399d0cdfd61fa473de3ab6dc858098`:
https://raw.githubusercontent.com/openpreserve/format-corpus/366f068cec399d0cdfd61fa473de3ab6dc858098/jhove-errors/PDF-HUL-87/EngHonorsCapstoneReport-Final.pdf
SHA-256: `57b482018e9b9d136d0e5c3f9f3c43a8938670938cfb879ec2805e307dfbaf96`.
It covers numeric tables embedded in single-column prose, including multiline
labels and headers, on pages 4, 8, and 11.

`libreoffice-justified-paragraph.pdf` is the unmodified LibreOffice fixture
`sd/qa/unit/tiledrendering/data/PDFSearch.pdf` at revision
`8d2c7f9d472e7445b58f10df5fb1a365ebbb5573`:
https://raw.githubusercontent.com/LibreOffice/core/8d2c7f9d472e7445b58f10df5fb1a365ebbb5573/sd/qa/unit/tiledrendering/data/PDFSearch.pdf
SHA-256: `34fc8df95a83449a29784553a75fb1f3fff58e38a03fd13b657ed07e42c64694`.
It covers two justified paragraphs whose widened word spaces exceed the default
column split threshold, while adjacent lines establish a continuous prose flow.

# IUCr small word spaces

`iucr-small-word-spaces.pdf` is the unmodified four-page Acta Crystallographica
article from the Open Preservation Foundation format corpus:
https://raw.githubusercontent.com/openpreserve/format-corpus/366f068cec399d0cdfd61fa473de3ab6dc858098/jhove-errors/PDF-HUL-11/S2053273314007578.pdf

SHA-256: `3f200c455962d0d3de8d11ff863c54157886ff6e0387a129bc5b1d1c49267f33`.
The extraction regression checks its original abstract and an isolated line
using its embedded font, distinguishing 0.204–0.215em word gaps from 0.011em
intraword kerning. The article retains its original copyright notices.

`libreoffice-pattern-fill.pdf` is the unmodified LibreOffice regression fixture
`sd/qa/unit/data/pdf/pattern-fill.pdf` at revision
`8d2c7f9d472e7445b58f10df5fb1a365ebbb5573`:
https://raw.githubusercontent.com/LibreOffice/core/8d2c7f9d472e7445b58f10df5fb1a365ebbb5573/sd/qa/unit/data/pdf/pattern-fill.pdf
SHA-256: `5942f1d91f51c41671bf11c6d513a53e7bf18657f1ae5fd0b26328b4a1314b5d`.
It covers a Separation spot color with a CMYK/Lab lut16 ICC alternate in four
pattern tiles. References use color-managed Poppler and LittleCMS 2 perceptual
conversion; the DeviceCMYK control changes only the ICCBased color-space array.

`pdfbox-3044-ligatures.pdf` is the unmodified Apache PDFBox regression fixture
`PDFBOX-3044-010197-p5-ligatures.pdf` at revision
`289a0b2c5bb15f5657ec8caa12da34532bf72cb9`:
https://raw.githubusercontent.com/apache/pdfbox/289a0b2c5bb15f5657ec8caa12da34532bf72cb9/pdfbox/src/test/resources/input/PDFBOX-3044-010197-p5-ligatures.pdf
SHA-256: `79f6d8bf755e3d39409f50b62b7de3b0e3592ba2b6904fd60e06e340554cc7b5`.
It covers word gaps smaller than 0.22 times the font's bounding-box height,
including a gap below 0.22em, with kerning inside Heavy, Large, provide, and
expansion. Tests retain the embedded font in an isolated first body line.

## Mixed cardinal text orientations

`pdfbox-angled-example.pdf` is the unmodified Apache PDFBox `AngledExample.pdf`
fixture (Apache-2.0), pinned to revision
`289a0b2c5bb15f5657ec8caa12da34532bf72cb9`:
https://raw.githubusercontent.com/apache/pdfbox/289a0b2c5bb15f5657ec8caa12da34532bf72cb9/tools/src/test/resources/org/apache/pdfbox/AngledExample.pdf

SHA-256: `b364ed2dd543e34179a7cb4fe2670dfbf1b0c6fd97859a65b92ceb1be8cd9376`

Covers vertical and horizontal text sharing a page, with exact-angle and
vertical-only controls derived in memory.

`ibooks-offset-columns.pdf` is the unmodified iBooks Author / Quartz fixture from
openpreserve/format-corpus at revision
`366f068cec399d0cdfd61fa473de3ab6dc858098`:
https://raw.githubusercontent.com/openpreserve/format-corpus/366f068cec399d0cdfd61fa473de3ab6dc858098/ebooks/iBooks%20Author%202.0%20%28327%29/lorem-ipsum-plus-image-updated.pdf
SHA-256: `31047b45155c889bb65d618e919b5071859f5eba90fc7e4cdfb8c364afaf4b91`.
Page 3 covers a left column wrapping an image and a right column with paragraph
gaps. The entire left body must precede the right column.

# PDF.js blend-mode image sampling fixture

`pdfjs-blendmode.pdf` is the unchanged `test/pdfs/blendmode.pdf` from Mozilla
PDF.js revision `9e2f31c8438ce32e38c4ef686c4698778315e708` (Apache-2.0).
SHA-256: `39ce34c2d32738c7c94970fd76559ecb9efd671f5ab99e515a853674e7a824ce`.
The pdftoppm image-downsampling tests compare its soft-masked Normal panel
against Poppler 26.09.0 at 1000px and 2000px.

`pdfjs-ArabicCIDTrueType.pdf` is the unmodified Mozilla PDF.js fixture (Apache-2.0)
from revision `9e2f31c8438ce32e38c4ef686c4698778315e708`:
https://raw.githubusercontent.com/mozilla/pdf.js/9e2f31c8438ce32e38c4ef686c4698778315e708/test/pdfs/ArabicCIDTrueType.pdf
SHA-256: `1cad1de912ba29f89a6d8b08bc5b0f84382874ffedab2c8f9e05ef608c265bb1`.
The four embedded Arabic CIDTrueType fonts cover visual-to-logical extraction
in default, layout and raw modes. Expected directional controls were checked
with Poppler 24.02.0; a Latin control is appended in memory.

`pdfjs-vertical.pdf` is the unmodified Mozilla PDF.js fixture (Apache-2.0)
from revision `9e2f31c8438ce32e38c4ef686c4698778315e708`:
https://raw.githubusercontent.com/mozilla/pdf.js/9e2f31c8438ce32e38c4ef686c4698778315e708/test/pdfs/vertical.pdf
SHA-256: `514511143db12309893fb69cdf98c76f2361c20da394f79fdff2c119ed7a4393`.
The pdftotext layout regression checks its two Identity-V Japanese columns
against Poppler, with a control swapping only their text operands in memory.

# PDF.js fallback-font XML regression fixture

`pdfjs-font_ascent_descent.pdf` is unchanged `test/pdfs/font_ascent_descent.pdf`
from Mozilla PDF.js revision `9e2f31c8438ce32e38c4ef686c4698778315e708`
(Apache-2.0; see `../../licenses/PDFJS-APACHE-2.0.txt`), SHA-256
`ac32f419e728d1fa96daa24172871f8d38cf7ad6a7f3076a2f86b76a6811517e`.
Its opaque glyph names and absent ToUnicode map exercise XML 1.0 character
filtering in `safe-bash-command-pdftotext/src/xml-characters.test.ts`.

`ibooks-layout-baselines.pdf` is the unmodified iBooks Author 1.1 / Quartz PDF
from openpreserve/format-corpus revision `366f068cec399d0cdfd61fa473de3ab6dc858098`:
https://raw.githubusercontent.com/openpreserve/format-corpus/366f068cec399d0cdfd61fa473de3ab6dc858098/ebooks/iBooks%20Author%201.1%20%28190%29/lorem-ipsum-plus-image.pdf
SHA-256: `90a0ffcfeff4fa3f94a265fd5e9fdc02441a7b35995b5ce0d2fffe735634089b`.
The document declares CC0. Its page-four columns have baselines offset by 5.2pt
at 16pt font size. `ibooks-layout-baselines.txt` is Poppler's page-four `-layout`
output; the regression ignores absolute leading indentation while checking rows
and inter-column spacing. Reduced controls retain the embedded Georgia font.

Incremental cross-reference warning regression (the prior revision omits its own xref-stream entry):

| File | Source | SHA-256 |
| --- | --- | --- |
| verapdf-ua-incremental-xref.pdf | https://raw.githubusercontent.com/veraPDF/veraPDF-corpus/bb75f4f0073d9350dfd058c0162a367e6fadf25e/PDF_UA-1/7.2%20Text/7.2-t11-fail-a.pdf | b785fdf02882de8118332e05f64143ac2b6e37a801c6ceedb74ea88d0f5ab2dc |

`verapdf-centered-table.pdf` is the unmodified veraPDF corpus fixture
`PDF_UA-1/7.2 Text/7.2-t11-fail-a.pdf` at revision
`bb75f4f0073d9350dfd058c0162a367e6fadf25e`:
https://raw.githubusercontent.com/veraPDF/veraPDF-corpus/bb75f4f0073d9350dfd058c0162a367e6fadf25e/PDF_UA-1/7.2%20Text/7.2-t11-fail-a.pdf
SHA-256: `b785fdf02882de8118332e05f64143ac2b6e37a801c6ceedb74ea88d0f5ab2dc`.
It covers a centered table heading whose horizontal extent is disjoint from
its column's body, and unchanged physical-layout extraction.

`pdfjs-issue9084.pdf` is the unmodified Mozilla PDF.js regression fixture at
revision `9e2f31c8438ce32e38c4ef686c4698778315e708`:
https://raw.githubusercontent.com/mozilla/pdf.js/9e2f31c8438ce32e38c4ef686c4698778315e708/test/pdfs/issue9084.pdf
SHA-256: `386a9969ea8387b99ee328e9a646d36f0037057318870b181f6b2120b2e6d4e8`.
It covers visible soft hyphens in a nonembedded ArialMT CID font, while preserving
U+00AD text extraction. The ASCII control changes only the final CMap mapping.

`pdfbox-GlyphLayoutBidi.pdf` is the unmodified Apache PDFBox fixture at revision
`289a0b2c5bb15f5657ec8caa12da34532bf72cb9` (Apache-2.0):
https://raw.githubusercontent.com/apache/pdfbox/289a0b2c5bb15f5657ec8caa12da34532bf72cb9/pdfbox-layout-awt/src/test/resources/pdf/GlyphLayoutBidi.pdf
SHA-256: `3139601afdb18c0686607d718469f4a10ed9500380e923aa9fd3aaa7ba0e2af5`.
It covers continuous Arabic text containing a painted CID without a Unicode mapping.

`pdfjs-knockout_smask.pdf` is the unmodified Mozilla PDF.js regression fixture
at revision `9e2f31c8438ce32e38c4ef686c4698778315e708` (Apache-2.0):
https://raw.githubusercontent.com/mozilla/pdf.js/9e2f31c8438ce32e38c4ef686c4698778315e708/test/pdfs/knockout_smask.pdf
SHA-256: `8c33ad7d984a62355e1c5643b50855ea82538756bc8303256a791177d186f540`.
It covers knockout shape under a luminosity soft mask, including nonisolated,
ordinary overlap, no-mask and alpha-mask dictionary controls.

`unigb-vertical.pdf` is PDFium's unmodified `testing/resources/vertical_text.pdf`
at revision `a84323421e94f484faca52dd9d027934eba42ab8` (BSD-3-Clause):
https://raw.githubusercontent.com/chromium/pdfium/a84323421e94f484faca52dd9d027934eba42ab8/testing/resources/vertical_text.pdf
SHA-256: `c3c1ce9243f3ebb8914fc7b5e8b78a4f4011f2d0d65382e3ba4cc312bea5f3e2`.
It covers UniGB-UTF16-V text without ToUnicode, CID widths and vertical metrics.
Tests derive horizontal, ToUnicode and embedded Encoding controls in memory.

- `pdfbox-solidconvertor.pdf`: Apache PDFBox `sample_fonts_solidconvertor.pdf`,
  revision `289a0b2c5bb15f5657ec8caa12da34532bf72cb9`, Apache-2.0.
  https://raw.githubusercontent.com/apache/pdfbox/289a0b2c5bb15f5657ec8caa12da34532bf72cb9/pdfbox/src/test/resources/input/sample_fonts_solidconvertor.pdf
  SHA256: `7400ec41f4274975fc4ae2d3eea076a2910491a74c97a7c2dfa653a84eac9c0a`.
  Czech nonembedded standard font fallback and embedded font rendering control.

`pdfjs-issue14953.pdf` is unchanged from Mozilla PDF.js
`test/pdfs/issue14953.pdf` at revision
`9e2f31c8438ce32e38c4ef686c4698778315e708` (Apache-2.0).
Its custom Type3 font has a nonstandard FontMatrix, zero FontBBox and glyph
bounds, and no descriptor ascent/descent. It exercises text extraction bounds
without clipping the rendered handwritten glyphs. The command regression also
rewrites its content stream in memory to test half-size text.
SHA-256: `9f197ad954ac7c36f24466e791102c78087b6329e072f701e609d7035cebbd24`.

`qpdf-resource-from-dr.pdf` is the unmodified qpdf `qpdf/qtest/qpdf/resource-from-dr.pdf`
at revision `534fa9a3c02378ea4725d9361dde16bf3d3d3d32` (Apache-2.0):
https://raw.githubusercontent.com/qpdf/qpdf/534fa9a3c02378ea4725d9361dde16bf3d3d3d32/qpdf/qtest/qpdf/resource-from-dr.pdf
SHA-256: `a277b1b65e9bf69b2afb9a6bb79eb867383f77dd0eaff63d9da5c0652f1c8d97`.
It covers generated list-box option rows, selected-row highlighting, and inherited
font resources. Tests derive isolated list and combo controls in memory.

`pdfjs-issue6605.pdf` is unchanged from Mozilla PDF.js
`test/pdfs/issue6605.pdf` at revision
`9e2f31c8438ce32e38c4ef686c4698778315e708` (Apache-2.0).
SHA-256: `a14f0c95f8f4afe1134161613276bd95e72b6dc7d494f5619c157dbf94a51984`.
It covers bitmap Type3 effective font sizes in HTML and text layout. Tests derive
scale-equivalent controls in memory by halving FontMatrix and doubling Tf.

The `verapdf-output-intent-*.pdf` fixtures exercise Apple RGB source colors with
an Adobe RGB (1998) catalog output intent. `verapdf-output-intent-input.pdf` is
unchanged from [veraPDF's A027 PDF/A-3 fixture](https://raw.githubusercontent.com/veraPDF/veraPDF-corpus/bb75f4f0073d9350dfd058c0162a367e6fadf25e/TWG%20test%20files/TWG%20test%20suite%20A027-pdfa3-fail-c.pdf)
(SHA256 `7e79c914809ab420930ecbe5ce30ee9080702eb8ca1bbc70d7d24a44b13d37c0`).
The explicit-icc control renames DefaultRGB to ProfileRGB and selects it using
`cs`/`scn`; explicit-no-intent additionally removes catalog OutputIntents.
Poppler 26.08 reports pixel (100,155) at `-scale-to 1000` as (118,203,247) with
the intent and (31,205,249) without it; MuPDF agrees within one channel level.

`pdfjs-tagged-toc.pdf` is the unmodified Mozilla PDF.js
`test/pdfs/bug1997343.pdf` at revision
`9e2f31c8438ce32e38c4ef686c4698778315e708` (Apache-2.0):
https://raw.githubusercontent.com/mozilla/pdf.js/9e2f31c8438ce32e38c4ef686c4698778315e708/test/pdfs/bug1997343.pdf
SHA-256: `759755768fbebf2b4ea36dcaa45520fbf66249d6a5844a5ebeecb62d5dfbb37c`.
It covers tagged LaTeX table-of-contents entries below a larger heading,
whose section numbers, titles and dot leaders must retain their logical grouping.

`pdfjs-tagged-toc-small-a.pdf` is the control for that fixture: only the
figure Form XObject 278 font-size operand changes from 160 to 16 (via qpdf).
It verifies that layout preserves the same bibliography rows beside either size
of figure text. SHA-256: `16ebd3ec6d9e410e40c7305737a98b7db50d0644765dd991ae29a98b224978f7`.

### pdfjs-issue6931_reduced.pdf

- Source: https://raw.githubusercontent.com/mozilla/pdf.js/9e2f31c8438ce32e38c4ef686c4698778315e708/test/pdfs/issue6931_reduced.pdf
- SHA-256: `917373f97930fe07e955bd2123919eb5fee1c1754b8c19247ac2b36a160f2ad3`
- Unchanged PDF.js regression fixture (Apache-2.0). Graphics-state `/TR` uses
  three distinct 256-entry sampled functions to render an RGB logo red on white;
  raw image extraction intentionally retains the dark source samples.

`pdfbox-acroforms-rotation.pdf` is the unmodified Apache PDFBox
`pdfbox/src/test/resources/org/apache/pdfbox/pdmodel/interactive/form/AcroFormsRotation.pdf`
at revision `289a0b2c5bb15f5657ec8caa12da34532bf72cb9` (Apache-2.0):
https://raw.githubusercontent.com/apache/pdfbox/289a0b2c5bb15f5657ec8caa12da34532bf72cb9/pdfbox/src/test/resources/org/apache/pdfbox/pdmodel/interactive/form/AcroFormsRotation.pdf
SHA-256: `43e770cb78cfc976b3b951f7acd068cc8e7dc5260b728d9a22745cc45dd7b01f`.
It covers independent multiline form appearances at all four quarter-turns on a
rotated page. Tests derive explicit empty page Resources and unrotated controls
in memory. `safe-bash-command-pdftotext/src/fixtures/acroforms-rotation-raw.txt`
is the native Poppler raw extraction reference for both pages.

### pdfjs-ArialNarrow.pdf

- Source: https://raw.githubusercontent.com/mozilla/pdf.js/9e2f31c8438ce32e38c4ef686c4698778315e708/test/pdfs/bug1671312_ArialNarrow.pdf
- SHA-256: `665ee9f8a2f7c235509217afdd302d152af520097dbfc29259c22deb11fafa62`
- Unchanged PDF.js regression fixture (Apache-2.0). Nonembedded ArialNarrow
  requires narrower substitute outlines while retaining authored text advances.

## ExtGState soft-mask image extraction

- `pdfjs-issue7891.pdf`: Mozilla PDF.js `test/pdfs/issue7891_bc0.pdf` at revision `9e2f31c8438ce32e38c4ef686c4698778315e708`, https://raw.githubusercontent.com/mozilla/pdf.js/9e2f31c8438ce32e38c4ef686c4698778315e708/test/pdfs/issue7891_bc0.pdf (SHA256 `e1059c2ab842bb77b89dfae40aa01ffd27914579639ab7728772886fdc44a316`). Image painted inside an ExtGState luminosity soft-mask form.
- `pdfjs-issue7891-poppler.png`: Native Poppler `pdfimages -png` reference extraction from a qpdf-normalized copy of that PDF; normalization preserves the image samples.

## Mixed-font physical layout

Three one-page controls derived from page 3 of openpreserve/format-corpus
`ebooks/iBooks Author 1.1 (190)/lorem-ipsum-openprintcopypw.pdf` at revision
`366f068cec399d0cdfd61fa473de3ab6dc858098`:
https://raw.githubusercontent.com/openpreserve/format-corpus/366f068cec399d0cdfd61fa473de3ab6dc858098/ebooks/iBooks%20Author%201.1%20%28190%29/lorem-ipsum-openprintcopypw.pdf
(source SHA-256 `964ef0fed1d9757e6b06f6197503b3e06223435d1a943e8a44ab5a1fd921716a`).
They retain the Georgia font/resources and replace the content stream with two
text fragments, serialized by qpdf. Native Poppler 26.08 emits
`tudin line   tas line\n\f` for all three.

- `layout-mixed-small-boundary.pdf`: left/right 16/8 pt, right baseline raised 4 pt; SHA-256 `a6998ee2495f9dd815e0f89f27ab8b059fd2d00944549603b348bb0e143bb1ac`.
- `layout-small-left-4.pdf`: left/right 8/16 pt, right baseline raised 4 pt; SHA-256 `08bccb2ee81ff696dac23d9432a7093eeacf01d3f245c76f5915fdb12b935a67`.
- `layout-large-left-12.pdf`: left/right 32/16 pt, right baseline raised 12 pt; SHA-256 `2f1ec10def3e90f7388298ab890b16e38c39b05d6e7aba56974243c30ed57475`.

### Occupied column beside a large label

- `occupied-column.pdf`: derived from page 3 of openpreserve/format-corpus at
  `366f068cec399d0cdfd61fa473de3ab6dc858098`,
  `ebooks/iBooks Author1.1(190)/lorem-ipsum-openprintcopypw.pdf`.
  Retains its embedded Georgia font/resources; replaces page content with a
  32 pt “tudin line” at (50, 320), 16 pt “tas line” at (533, 324), and
  16 pt “last line” at (533, 308). Exercises separate occupied right-column
  baselines beside larger text. Original source SHA-256:
  `964ef0fed1d9757e6b06f6197503b3e06223435d1a943e8a44ab5a1fd921716a`.

## Hebrew orientation ordering

`orientation-hebrew.pdf` is unchanged PDFium `testing/resources/hebrew_mirrored.pdf`
at revision `a84323421e94f484faca52dd9d027934eba42ab8` (BSD-3-Clause).
Source: https://raw.githubusercontent.com/chromium/pdfium/a84323421e94f484faca52dd9d027934eba42ab8/testing/resources/hebrew_mirrored.pdf
SHA-256: `1023771b723835b53c3078ae872ad702e8e9aa411ff3304cab4d11f4b6f3af8e`.
Embedded NotoSansHebrew subset: SIL Open Font License. Tests change the lower
text matrix or upper line position in memory to check traversal order.

# PDF.js mixed-font word metrics

`pdfjs-bug1539074.1.pdf` is unchanged `test/pdfs/bug1539074.1.pdf` from
Mozilla PDF.js revision `9e2f31c8438ce32e38c4ef686c4698778315e708` (Apache-2.0).
SHA-256: `3f782014f96d107a4b5bb34a6ef318296cc1189b40489a13cb370a47f4ea9157`.
It covers word bounds across Type1 fonts with different ascent/descent metrics.

# qpdf overlapping Form text

`overlapping-forms.pdf` is unchanged
`qpdf/qtest/qpdf/job-json-underlay-overlay-password.pdf` from qpdf revision
`534fa9a3c02378ea4725d9361dde16bf3d3d3d32` (Apache-2.0). SHA-256:
`491b9fed88c968855933fbaea998760b6422051315bbf57ce3bb186c79ff1042`.
The derived controls `overlapping-forms-potato-only.pdf` and
`overlapping-forms-original-only.pdf` remove Fx1 and Fx0 invocations, respectively.
`overlapping-forms-separated.pdf` changes only Fx1's baseline from 720 to 680.
All retain the rotated blue phrase.

The derived `overlapping-forms-kern100.pdf` and `overlapping-forms-kern300.pdf`
remove the original phrase and use `[(P) 100 (otato)] TJ` / `[(P) 300 (otato)] TJ`.
`overlapping-forms-kern300-single.pdf` also removes the rotated blue Form.
`overlapping-forms-duplicate.pdf` paints the Potato Form twice to check suppression.

### JPEG grayscale swatches

`jpeg-gray-swatches.jpg` is a synthetic 320×64 grayscale JPEG generated with Pillow
(quality 95, no subsampling). Its five 64-pixel-wide swatches have sample values
0, 64, 128, 192, and 255. It covers PDF Separation/DeviceN tint transforms and
Decode polarity independently of JPEG compression artifacts.

### MuPDF name-keyed CFF in a composite font

`mupdf-name-keyed-cff.pdf` is a synthetic PyMuPDF `insert_htmlbox` document:
a 300×150 page, rectangle (20, 20, 280, 130), HTML `<p>CABIN 2048</p>`,
and CSS `body {font-size:24px;}`. It was subset, cleaned, and deflated.
SHA-256: `94995b6ce97862bdbcc2966b4dc9d6eab7e6c532adb40e6a850ef6ab377a162f`.
The embedded Charis SIL Regular subset is SIL Open Font License. Its CFF is
name-keyed (no ROS) despite the Type0 / Identity-H / CIDFontType0C PDF wrapper.
`mupdf-name-keyed-cff.png` is the native MuPDF 72-DPI rendering; subsetting
and cleaning leave these pixels unchanged. Poppler 24.02 independently
confirms the same glyphs and placement.

### JPEG 2000 invoice scan

`invoice-lossless.j2k` is a synthetic 800×320 RGB invoice with two text lines
and three solid color swatches, encoded losslessly with Pillow/OpenJPEG.
Its 38,301-byte codestream exercises coefficient backing locality on realistic
scan dimensions. Native OpenJPEG's RGBA SHA-256 is
`5ad244fad9070850df54c72eaa5b16e1661f590b08c6f7beaa6be4333aca9d25`.

`rgb-wavelet-lossy.j2k` is a synthetic 129×73 RGB grid encoded with Pillow's
OpenJPEG encoder (`no_jp2=True, irreversible=True`). For each `(x, y)`, the
channels are `(13*x + 7*y) % 256`, `(3*x + 17*y) % 256`, and
`(11*x + 5*y) % 256`. It exercises the irreversible 9/7 wavelet with odd edges.
Native OpenJPEG's RGBA SHA-256 is
`bfa9806bda9ede7873cfea900b9daedf963ac94752a7a0a73069e1a004d3e067`.
The original buffered PDF.js decoder's RGBA SHA-256 is
`fea5dafb84e1d03b6f9e373d81aece4905f85eea03f44595fd8047fcc8eb1a32`;
the stored wavelet regression preserves those pixels exactly.

# Text extraction outline storage regressions

The `text-outlines-*` files are generated single-page PDFs with an embedded
DejaVu Sans subset, containing 1,000 or 7,000 repeated A glyphs. The invisible
control uses text rendering mode 3 instead of mode 0. DejaVu changes are public
domain; the original Bitstream font license is in
`../../licenses/DEJAVU-BITSTREAM.txt`.

`irs-p17-2025-page72.pdf` is physical page 72, reduced with qpdf from the
[IRS 2025 Publication 17](https://www.irs.gov/pub/irs-pdf/p17.pdf)
(3,088,632 bytes, 142 pages). This U.S. government publication is public domain.
The raw/layout output hashes in `../extract/text-outline-io.test.ts` preserve
the complete pre-optimization extraction output.

| File | SHA-256 |
| --- | --- |
| text-outlines-1000.pdf | f1f84e8479f45f3794ce9771cac27b4ca3bf7fd4dff26bfbbad15828ddeb0b93 |
| text-outlines-7000.pdf | 262e5f99c45db7b2222e1896f4d016ce35d5adebc15b95be6847ba8fd62278d1 |
| text-outlines-7000-invisible.pdf | 1d247ead8c645a4f3bc14ad7d1924b57ffd0e61414482fa4b28325f9fc0118f4 |
| irs-p17-2025-page72.pdf | a0df679ea528702e880de113e0fd8332549214968ff454aa6570fadc2643c6dd |

`senate-expenditures.pdf` is the U.S. Senate expenditure page distributed in
[pdfplumber's public fixtures](https://github.com/jsvine/pdfplumber/blob/stable/tests/pdfs/senate-expenditures.pdf).
This U.S. government document is public domain. SHA-256:
`16921f0fc9b2c6039b23b694e0317917118ad7dd2b3a95a88518b7e144df527c`.
The Senate, IRS and repeated-glyph pages also exercise retained previews in
`../render/glyph-preview-quota.test.ts`: the pre-optimization RGBA hashes are
preserved while bounding backing-file peaks and read/write traffic at 50 MiB
per file, including an 8-DPI preview of all 7,000 glyphs.

`actual-text-repeat.pdf` is a minimal generated PDF with two independent
`/ActualText (ONE)` spans painting A and B at different baselines. Poppler
24.02.0 emits two ONE occurrences in logical, raw, and layout modes; PDFium
extracts `ONEONE`. These recorded results are checked by
`scripts/pdf-actual-text-spans.test.ts` without invoking native tools.

`ccitt-t4-0.bin` and `ccitt-t4-4.bin` are generated libtiff Group 3 strips
for a 256×256 checkerboard with 16×16 cells, using T4Options 0 and 4
(unaligned and byte-aligned EOLs). Poppler's extracted samples start with
white and alternate every 16 pixels horizontally and vertically; all 65,536
pixels match this arithmetic oracle. The packed samples have SHA-256
`296f6a0b9adbf7ac4ef86600857e9f1fddd7b50b5171cae8a71b600a23341916`.
