# Concurrent WASM execution — interim

Each trial runs simultaneous calls in one fresh process with independent SafeFS instances and a shared package cache. Actual process peaks are measured; individual peaks are never added. Every completed output is independently checked, all calls overlap at the execution barrier and reservations return to zero.

Cells show peak RSS min–max MiB / median total process CPU seconds (valid cold count). Counts below ten are provisional.

| Library | Node ×1 | Node ×2 | Node ×4 | Bun ×1 | Bun ×2 | Bun ×4 |
|---|---:|---:|---:|---:|---:|---:|
| 7zip | 131.9–135.0 / 0.407 (valid 10/10) | 159.2–167.2 / 0.602 (valid 10/10) | 215.3–228.7 / 0.981 (valid 10/10) | 135.8–145.6 / 0.455 (valid 10/10) | 168.6–184.9 / 0.686 (valid 10/10) | 233.8–258.1 / 1.130 (valid 10/10) |
| libvips | 247.0–251.4 / 0.546 (valid 10/10) | 375.5–410.7 / 0.860 (valid 10/10) | 634.7–676.0 / 1.456 (valid 10/10) | 207.0–235.8 / 0.646 (valid 10/10) | 317.2–354.0 / 1.029 (valid 10/10) | 474.6–563.5 / 1.790 (valid 10/10) |
| mupdf | 180.9–182.7 / 0.432 (valid 10/10) | 217.4–220.8 / 0.639 (valid 10/10) | 288.8–310.7 / 0.973 (valid 10/10) | 241.1–256.2 / 0.536 (valid 10/10) | 298.6–315.9 / 0.760 (valid 10/10) | 383.9–399.6 / 1.209 (valid 10/10) |
| typst | 285.4–301.2 / 0.736 (valid 10/10) | 394.6–423.2 / 1.042 (valid 10/10) | 641.9–703.5 / 1.765 (valid 10/10) | 337.3–395.3 / 0.958 (valid 10/10) | 580.7–645.7 / 1.897 (valid 10/10) | 977.8–1054.7 / 3.739 (valid 10/10) |
| pandoc | 379.6–383.6 / 1.635 (valid 10/10) | 523.8–545.5 / 3.053 (valid 10/10) | 792.9–945.6 / 4.754 (valid 10/10) | 983.7–997.9 / 2.362 (valid 10/10) | 1490.4–1629.6 / 4.643 (valid 10/10) | 2665.9–3011.4 / 9.207 (valid 10/10) |
| duckdb | 585.3–606.1 / 1.815 (valid 10/10) | 909.5–961.0 / 3.011 (valid 10/10) | 1490.5–1696.3 / 5.456 (valid 10/10) | 611.6–648.2 / 2.218 (valid 10/10) | 879.7–927.7 / 3.591 (valid 10/10) | 1371.6–1444.7 / 6.336 (valid 10/10) |
| soffice | 1339.7–1377.3 / 4.160 (valid 10/10) | 2274.0–2368.7 / 6.884 (valid 10/10) | 3824.0–3964.3 / 10.496 (valid 10/10) | 1694.1–1737.9 / 4.683 (valid 10/10) | 2763.5–2969.2 / 9.365 (valid 10/10) | Stopped above 4 GiB |

Bun soffice at width four exceeded the collector’s sampled 4 GiB stop limit during qualification. This is an imposed stop, not an engine OOM or a measured upper bound; no successful cost is assigned. Its original interrupted result is retained.

Total CPU covers all calls; dividing it by completed outputs describes amortized cost only for the same width/profile. The execution barrier proves overlapping promises, not that every engine receives CPU simultaneously. These workloads use each package’s same validated small fixture as the cold single-call cohort.
