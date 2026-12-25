# HEIC YCbCr 4:2:0 compatibility check

This separate corpus encodes the original synthetic color/noise/alpha images at quality 80, HEVC 4:2:0, matrix coefficients 6. It is lossy: reference pixels are independently decoded by native Pillow-HEIF, while original-source quality loss is recorded separately. This does not model a complete camera/HDR/metadata pipeline. The frozen primary lossless RGB costs and exact-pixel results remain unchanged.

All 21/21 routes executed; 3 outputs exactly match the native reference. Each row compares every RGBA byte after exit. No tolerance was substituted for equality, and no costs from these diagnostics enter the decision tables.

| Route / image | Exact native match | Different R / G / B / A bytes | Largest channel error · 8-bit levels |
|---|---|---|---:|
| native · native · small | Yes | 0 / 0 / 0 / 0 | 0 |
| classic · node · small | No | 0 / 0 / 0 / 365 | 1 |
| classic · bun · small | No | 0 / 0 / 0 / 365 | 1 |
| wasm · node · small | No | 0 / 0 / 0 / 365 | 1 |
| wasm · bun · small | No | 0 / 0 / 0 / 365 | 1 |
| magick · node · small | No | 0 / 0 / 0 / 365 | 1 |
| magick · bun · small | No | 0 / 0 / 0 / 365 | 1 |
| native · native · medium | Yes | 0 / 0 / 0 / 0 | 0 |
| classic · node · medium | No | 0 / 0 / 0 / 10703 | 1 |
| classic · bun · medium | No | 0 / 0 / 0 / 10703 | 1 |
| wasm · node · medium | No | 0 / 0 / 0 / 10703 | 1 |
| wasm · bun · medium | No | 0 / 0 / 0 / 10703 | 1 |
| magick · node · medium | No | 0 / 0 / 0 / 10703 | 1 |
| magick · bun · medium | No | 0 / 0 / 0 / 10703 | 1 |
| native · native · large | Yes | 0 / 0 / 0 / 0 | 0 |
| classic · node · large | No | 480 / 701 / 861 / 80929 | 3 |
| classic · bun · large | No | 480 / 701 / 861 / 80929 | 3 |
| wasm · node · large | No | 480 / 701 / 861 / 80929 | 3 |
| wasm · bun · large | No | 480 / 701 / 861 / 80929 | 3 |
| magick · node · large | No | 480 / 701 / 861 / 80929 | 3 |
| magick · bun · large | No | 480 / 701 / 861 / 80929 | 3 |

| Image | Generated JS, WASM and ImageMagick outputs identical to each other | All RGB bytes equal native | All alpha bytes equal native |
|---|---|---|---|
| small | Yes | Yes | No |
| medium | Yes | Yes | No |
| large | Yes | No | No |

The native build is a reference for this comparison, not a mathematical proof that any one rounded pixel is uniquely correct. A one-level difference is still recorded as an exact-match failure. Identical output between the generated JavaScript and WASM builds does not make either a universal replacement for native decoding. The tested ImageMagick command has its own pinned engine build; its agreement here does not establish broader format or command equivalence.

[Complete channel counts and output hashes](heif-yuv420-summary.json) · [Original-source losses and native encoder settings](heif-yuv420-fixtures.json) · [Frozen driver and input hashes](heif-yuv420-receipt.json) · [Independent retained-byte verification](heif-yuv420-integrity.json) · [Rendered medium native reference](heif-yuv420-fixtures/medium.png) · [Primary performance comparison](HEIF-CURRENT.md).
