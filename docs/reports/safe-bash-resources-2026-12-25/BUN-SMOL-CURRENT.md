# Bun memory mode comparison — interim

Bun documents --smol as using less memory while collecting garbage more often. This cohort measures its actual behavior with unchanged published WASM engines. Cells show process peak RSS min–max MiB / median CPU seconds (valid cold count). Counts below ten are provisional.

| Package | Default Bun | Bun --smol |
|---|---:|---:|
| 7zip | 135.1–143.2 / 0.4361 (n=10) | 129.3–139.9 / 0.4485 (n=10) |
| duckdb | 601.1–638.6 / 2.2510 (n=10) | 600.8–641.9 / 2.2144 (n=10) |
| ffmpeg | 274.4–287.6 / 0.6481 (n=10) | 270.5–283.8 / 0.6283 (n=10) |
| fontconfig | 74.0–78.4 / 0.1193 (n=10) | 72.5–80.2 / 0.1228 (n=10) |
| imagemagick | 334.5–357.3 / 0.9424 (n=10) | 335.6–378.3 / 0.9261 (n=10) |
| jq | 91.2–95.4 / 0.1776 (n=10) | 87.9–92.7 / 0.1794 (n=10) |
| libvips | 217.7–230.8 / 0.6622 (n=10) | 208.8–229.4 / 0.6428 (n=10) |
| mupdf | 230.0–250.7 / 0.5373 (n=10) | 243.7–258.2 / 0.5406 (n=10) |
| pandoc | 973.6–1021.8 / 2.3273 (n=10) | 942.3–1028.6 / 2.2705 (n=10) |
| poppler | 227.8–272.3 / 1.1110 (n=10) | 262.7–281.1 / 1.1231 (n=10) |
| qpdf | 96.9–101.1 / 0.1765 (n=10) | 95.4–102.5 / 0.1804 (n=10) |
| soffice | 1648.6–1745.4 / 4.6010 (n=10) | 1636.9–1749.0 / 4.6993 (n=10) |
| sox | 79.8–94.4 / 0.1421 (n=10) | 80.3–85.2 / 0.1480 (n=10) |
| typst | 349.9–404.6 / 0.9764 (n=10) | 344.9–396.9 / 0.9749 (n=10) |
| xmllint | 80.0–88.0 / 0.1387 (n=10) | 78.5–83.9 / 0.1443 (n=10) |

These are fresh default-mode controls collected alongside the flag cohort; historical Bun trials are not pooled in. All outputs receive the same independent checks. --smol is not a WASM linear-memory ceiling or a promise of smaller whole-process RSS. Do not recommend the flag based on its description alone.

Four heavy engines additionally run20calls per mode; those single-process diagnostics and same-round ratios are in bun-smol-summary.json. Exact runtime binary, selected CLI flag, drivers and inputs are pinned in bun-smol-receipt.json. No production defaults were changed.

Supporting evidence: [bun-smol-receipt.json](bun-smol-receipt.json).
