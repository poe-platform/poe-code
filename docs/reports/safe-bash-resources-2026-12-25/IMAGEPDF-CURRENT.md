# Additional ImageMagick and qpdf WASM engines — interim

These engines were installed separately at exact public registry artifacts. They are candidates, with no production integration. Cold cells show **kernel whole-process peak RSS min–max MiB / median CPU seconds**, including startup, input setup and output capture. Counts below ten remain provisional.

| Engine / runtime / size | Valid trials | Peak RSS MiB | CPU seconds | Output bytes |
|---|---:|---:|---:|---:|
| magick32 / bun / large | 10/10 | 283.4–315.1 | 0.9202 | 32231–32231 |
| magick32 / bun / small | 10/10 | 235.7–256.7 | 0.6754 | 9921–9921 |
| magick32 / node / large | 10/10 | 227.1–243.4 | 0.7638 | 32231–32231 |
| magick32 / node / small | 10/10 | 176.9–181.5 | 0.4088 | 9921–9921 |
| magick64 / node / large | 10/10 | 237.5–249.7 | 0.8706 | 32231–32231 |
| magick64 / node / small | 10/10 | 184.1–188.8 | 0.4600 | 9921–9921 |
| qpdf / bun / large | 10/10 | 73.9–76.2 | 0.1321 | 23307–23307 |
| qpdf / bun / medium | 10/10 | 67.7–70.3 | 0.1002 | 6441–6441 |
| qpdf / bun / small | 10/10 | 64.9–66.6 | 0.0852 | 2293–2293 |
| qpdf / node / large | 10/10 | 75.2–78.2 | 0.1205 | 23307–23307 |
| qpdf / node / medium | 10/10 | 69.4–72.1 | 0.0823 | 6441–6441 |
| qpdf / node / small | 10/10 | 67.8–70.8 | 0.0733 | 2293–2293 |

**ImageMagick:** wrapper 0.0.47 embeds ImageMagick 7.1.2-37, Q8, in separate wasm32 and wasm64 builds. It resizes the same 1600×1200 / 3200×2400 PPMs used for libvips and Sharp to half size with explicit Lanczos, then encodes PNG. Every output is independently decoded and compared against native Pillow Lanczos over every pixel, with mean absolute channel error below 3/255. The qualification image was visually inspected. This is a direct API route, without the SafeFS/worker CLI adapter; its resource cost includes that deployment distinction. The loaded wasm32 binary is 15,647,232 bytes; wasm64 is 16,029,589 bytes. The npm package ships both, while each measured process loads one. Binary bytes are not a peak-RSS saving estimate. Its reported delegates include JPEG, WebP, HEIC and JXL, but this task does not qualify those formats.

The existing Safe Bash ImageMagick WASM package is version 0.0.38, with upstream 7.1.2-38 Q16 HDRI. This candidate is a lower-precision Q8 build, not a like-for-like replacement. A no-resize test containing every one of the 65,536 grayscale levels requested 16-bit PNG from both: Q8 emitted an 8-bit PNG with 256 levels, while the existing Q16 HDRI command preserved all 65,536 exactly. On a common 16-bit scale, Q8 maximum sample error was 128/65,535; the original unscaled code-value error is excluded. See image-precision-v2.json. The 8-bit resize benchmark cannot expose this precision loss. Both wasm32 runtimes qualify for that resize task. Node also supports the wasm64 build. **Bun 1.4.2 rejects wasm64 because Memory64 is disabled** on both tested sizes; these two failures have no successful cost cell. No alternative flags or binary were silently substituted. Memory64 is an addressing feature, not a claim of lower physical memory.

**qpdf:** actual engine 11.0.0 through wrapper 0.0.2, published in July 2022. The CLI linearizes supplied 3-, 12- and 48-page PDFs. Every measured output has its linearization dictionary, page count and every expected text line checked. All six saved qualification PDFs pass the engine’s structural linearization check; native MuPDF independently renders all 126 pages with every RGB pixel equal to the original. First-page output was visually inspected. Failed blank-PNG and original-nonlinearized-PDF controls verify the output oracles reject incorrect work.

qpdf performs structural PDF rewriting. It is not a PDF renderer, text layout engine or replacement for LibreOffice conversion. Safe Bash already ships a newer QPDF 12.4.3 engine in package 0.0.6 with the SafeFS worker and budget contract. The older standalone 11.0.0 candidate does not fill a missing QPDF capability; it is an alternate artifact/interface measurement. Its lower resource cost is not a reason to replace the newer bounded integration. Ghostscript’s pdfwrite, MuPDF’s rendering and qpdf’s linearization are different tasks and should not share a fastest-engine ranking.

## Twenty large image operations per process

Each row reports independently started processes that reuse one initialized ImageMagick engine. All 20 output PNGs per process are independently decoded and checked. Total CPU divided by 20 includes startup. These are process observations, not additional cold trials.

| Engine / runtime | Complete processes | Whole-process peak RSS range MiB | Median amortized CPU seconds / call |
|---|---:|---:|---:|
| magick32 / node | 3/3 | 235.9–241.1 | 0.2525 |
| magick64 / node | 3/3 | 257.6–262.8 | 0.3052 |
| magick32 / bun | 3/3 | 294.4–316.9 | 0.2534 |

Exact artifacts and licenses: imagepdf-install-receipt.json, imagepdf-candidate-metadata.json and installed NOTICE files. Driver/fixture hashes: imagepdf-qualification-receipt.json and imagepdf-cold-receipt.json. Full-page checks: imagepdf-raster-qualification.json. Actual qpdf version/structural check: qpdf-engine-inspection.json and its raw output. Machine-readable costs and every run key: imagepdf-summary.json.

Supporting evidence: [image-precision-v2.json](image-precision-v2.json) · [imagepdf-candidate-metadata.json](imagepdf-candidate-metadata.json) · [imagepdf-cold-receipt.json](imagepdf-cold-receipt.json) · [imagepdf-qualification-receipt.json](imagepdf-qualification-receipt.json) · [imagepdf-raster-qualification.json](imagepdf-raster-qualification.json) · [qpdf-engine-inspection.json](qpdf-engine-inspection.json).
