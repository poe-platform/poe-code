# resvg with supplied fonts and SVG features — interim

12/12 routes qualified, 0 failed qualifications. 120/120 successful cold trials of 120 planned; 12/12 cells have ten successes. 12/12 repeated processes passed of 12 planned.

This extends the earlier geometric SVG workload. Each panel contains supplied DejaVu Sans text in Latin, Greek, Cyrillic, Arabic and Hebrew, rounded clipping, a linear gradient, a luminance mask and a rotated path. The three fixtures render one, four and twelve panels on a 960-pixel-wide canvas. Both resvg packages are version 2.6.2; native Rust is hosted by Node/Bun through N-API, and WASM uses the same runtime hosts.

Cells show kernel whole-process peak RSS range MiB / median user plus system CPU seconds, with successes/attempts. Fewer than ten successes is provisional. Qualification costs and earlier geometric workloads are excluded.

| Input | Native · Node | WASM · Node | Native · Bun | WASM · Bun |
|---|---:|---:|---:|---:|
| small: 960×360, 1 panels | 63.5–63.9 / 0.0411 (10/10; target 10) | 134.8–144.9 / 0.2992 (10/10; target 10) | 38.3–38.9 / 0.0257 (10/10; target 10) | 85.2–96.2 / 0.1650 (10/10; target 10) |
| medium: 960×1440, 4 panels | 72.0–72.5 / 0.0679 (10/10; target 10) | 154.6–166.2 / 0.4224 (10/10; target 10) | 47.0–47.3 / 0.0520 (10/10; target 10) | 93.5–101.8 / 0.2372 (10/10; target 10) |
| large: 960×4320, 12 panels | 94.6–96.3 / 0.1395 (10/10; target 10) | 175.5–185.0 / 0.5479 (10/10; target 10) | 69.9–71.1 / 0.1220 (10/10; target 10) | 142.2–158.3 / 0.5460 (10/10; target 10) |

Every output is decoded after process exit with Pillow. Independent region checks require all text bands, exact clipped interiors/white exteriors, gradient and mask endpoints and the transformed path. Every output also matches the complete decoded RGBA pixels of the same-version native reference. The reference was visually inspected. Native/WASM agreement here is comparison within the same upstream renderer, not correctness against an independent SVG implementation or a comprehensive text-shaping suite.

Both routes retain the SVG and font bytes for the same lifetime. The native API loads its explicit font file when constructing each renderer; the WASM API accepts the same font bytes as a buffer. System-font discovery is disabled. This required API difference is included in the measured cost. The process also includes module import, input reads, renderer construction, PNG output writing and settling; the semantic oracle runs externally.

## Twenty renders in one process

The medium input is rendered twenty times with a fresh renderer instance per call, while the module and input/font bytes are reused. Three processes are planned per route. Explicit WASM objects are freed; native objects use automatic garbage collection. Final RSS is a point 500 ms after the input/font/render closures are dropped. Module caches may remain; this is neither an extended-idle measurement nor a proof of a memory leak.

| Route | Successful / attempted / planned processes | Peak RSS MiB | Total CPU s | RSS after references dropped MiB |
|---|---:|---:|---:|---:|
| node / native | 3 / 3 / 3 | 187.9–188.1 | 0.7252–0.7563 | 93.8–158.2 |
| node / wasm | 3 / 3 / 3 | 152.4–164.3 | 1.3824–1.4476 | 120.4–136.6 |
| bun / native | 3 / 3 / 3 | 77.4–77.9 | 0.7050–0.7142 | 71.4–71.7 |
| bun / wasm | 3 / 3 / 3 | 104.7–121.2 | 1.4353–1.4914 | 88.1–106.4 |

Exact engines, binaries, font, fixtures, sources and integration boundaries: [receipt](svg-text-receipt.json). Every successful/failed key and full precision values: [results](svg-text-summary.json). Independent numerical/image checks: [verification](svg-text-integrity.json). [Inspected reference rendering](svg-text-artifacts/svg-text-qualification-node-native-small/output-0.png), [visual observations](svg-text-visual-check.json) and [external-decoder identity](svg-text-validation-receipt.json). The decoder identity receipt was captured during this cohort; its timestamp is not a pre-run hash attestation. This candidate remains optional; no production package or default registration has changed.
