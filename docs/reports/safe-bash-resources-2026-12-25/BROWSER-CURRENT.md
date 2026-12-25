# Browser WASM measurements — interim

Audit remains active through 2026-12-25 16:36:17 UTC. Values are sampled peaks, not exact kernel high-water counters.

| Library | Valid / attempted cold trials | Complete PSS peak range MiB | Summed RSS peak range MiB | Median observed CPU seconds |
|---|---:|---:|---:|---:|
| 7zip | 10 / 12 | 399.4–410.0 | 964.1–990.2 | 0.520 |
| duckdb | 10 / 10 | 746.8–775.9 | 1331.0–1356.7 | 1.890 |
| ffmpeg | 10 / 11 | 573.8–607.7 | 1154.2–1190.1 | 0.915 |
| fontconfig | 10 / 11 | 362.9–368.6 | 937.8–988.9 | 0.270 |
| imagemagick | 10 / 10 | 537.5–556.1 | 1110.3–1141.9 | 0.935 |
| jq | 10 / 10 | 371.0–382.2 | 952.5–1007.8 | 0.350 |
| libvips | 10 / 12 | 459.4–471.1 | 1036.5–1049.1 | 0.630 |
| mupdf | 10 / 11 | 442.9–457.0 | 1017.1–1040.1 | 0.565 |
| pandoc | 10 / 12 | 621.6–665.1 | 1188.7–1225.9 | 1.730 |
| poppler | 10 / 13 | 451.1–465.2 | 1035.4–1048.7 | 1.095 |
| qpdf | 10 / 11 | 377.2–385.6 | 931.5–977.3 | 0.325 |
| soffice | 10 / 12 | 1443.6–1547.8 | 2023.3–2132.9 | 5.060 |
| sox | 10 / 10 | 367.0–382.5 | 953.6–968.5 | 0.290 |
| typst | 10 / 13 | 601.0–630.4 | 1182.7–1215.2 | 1.140 |
| xmllint | 10 / 10 | 368.8–379.2 | 945.6–977.6 | 0.295 |

Sampled process-tree measurements on installed Chrome, fresh application session. Browser launch, orchestrator/server, screenshots and teardown excluded; localHTTP artifact upload included. Shared page RSS is counted repeatedly; PSS apportions shared pages. Do not compare these to exact kernel wait4 Node/Bun peaks as if boundaries were identical.
Strict sampling qualification: all before/after CDP PIDs observed; highest sampled PSS has no missing process PSS; independent complete output checks pass. Sampling can still miss transient peaks/short-lived children; CPU is observed lower-bound evidence, not exact full-session CPU.
Original failed trials stay excluded and visible; replacements use unchanged thresholds. PSS values are samples, not memory ceilings. Fewer than ten valid trials is provisional.
The process tree is not an atomic snapshot; each sample traverses processes in turn. Actual intervals rather than requested20ms determine resolution; process churn is recorded.

The same small fixtures and independent semantic validators as the Node/Bun WASM cohort are used. Exact bundles, browser versions, fixtures, complete process samples, output validations and rejected attempts remain in browser-cold-receipt.json and browser-runs/.

Supporting evidence: [browser-cold-receipt.json](browser-cold-receipt.json).
