# OCR cost and output quality — interim

The frozen published command version 0.0.48 calls @poe-platform/tesseract 0.1.56, whose loader executes a native .node addon. Its notice identifies Tesseract 5.5.2 and Leptonica behind Rust bindings. The other route is Tesseract.js 7 with its exact nested WASM core and pinned English model. These are concrete deployment routes; the first is not pure TypeScript or WASM. Engine/model artifacts are not held identical across the two routes, so accuracy differences are deployment observations, not an isolated effect of native versus WASM execution.

| Fixture | Published native addon · Node: peak RSS range / median CPU | Tesseract.js WASM · Node: peak RSS range / median CPU | Native / WASM word error rate |
|---|---:|---:|---:|
| card | 103.2–104.4 MiB / 0.1725 s (n=10) | 130.8–137.5 MiB / 0.3883 s (n=10) | 0.000% / 0.000% |
| page | 117.0–118.8 MiB / 0.5468 s (n=10) | 156.7–164.3 MiB / 1.3807 s (n=10) | 0.000% / 0.000% |
| scan | 116.5–117.8 MiB / 0.5131 s (n=10) | 149.8–160.3 MiB / 1.2929 s (n=10) | 0.000% / 0.837% |

All 60 cold processes produced readable results. Quality is scored separately against the rendering source text. The card is 3 lines; the page is 27 lines; the scan rotates the same page 1.2 degrees, applies Gaussian blur 0.35 and deterministic luminance noise [-6,6]. All use 28 pixel DejaVu Sans and PSM 6. This is a controlled English single-column corpus, not proof of multilingual, handwriting, tabular or real-scanner accuracy.

The frozen native Rust shell and Rust/WASM shell return command-not-found for tesseract on all 3 fixtures. Their failed attempts remain evidence of availability; their RSS is not ranked against successful OCR. This does not mean the separately published native addon is unavailable.

Exact image/font hashes and rendering transforms are in ocr-corpus-receipt.json. Full recognized outputs from qualification and first cold trials remain in ocr-corpus-artifacts. Resource/quality ranges and the native loader/binary hashes are in ocr-corpus-summary.json.

[Exact cold trial and quality records](ocr-corpus-summary.json) · [Input images, font and transformations](ocr-corpus-receipt.json).
