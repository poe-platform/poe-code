# Repeated 100-call processes — interim

16/16 additional processes finished. Four engines selected because of high cold or retained memory and large runtime differences in the original cohort. Each package/runtime targets three processes total: the original plus two new runs.

Each range describes separate processes. Peak is kernel RSS; idle is a point reading about 32 seconds after handles dropped. CPU is the range of each process’s median for calls 2–100. All 100 outputs in every successful process are independently checked; no forced GC.

| Engine / runtime | Successful / attempted / planned processes | Peak RSS MiB | Final idle RSS MiB | Later-call CPU s | Settled RSS drift MiB |
|---|---:|---:|---:|---:|---:|
| soffice / node | 3 / 3 / 3 | 1778.5–1811.6 | 720.7–1074.7 | 2.9732–3.4231 | 100.2–240.9 |
| soffice / bun | 3 / 3 / 3 | 1799.1–1842.1 | 349.3–364.9 | 4.3626–4.6093 | 28.5–54.4 |
| duckdb / node | 3 / 3 / 3 | 732.3–760.9 | 363.1–520.7 | 0.9577–1.1474 | 55.8–71.1 |
| duckdb / bun | 3 / 3 / 3 | 795.1–828.7 | 329.1–332.2 | 1.1557–1.2056 | 44.9–80.7 |
| pandoc / node | 3 / 3 / 3 | 407.1–423.2 | 284.9–321.0 | 0.4276–0.4580 | -2.1–13.9 |
| pandoc / bun | 3 / 3 / 3 | 978.1–988.6 | 78.5–85.0 | 0.3871–0.4279 | 0.7–6.8 |
| typst / node | 3 / 3 / 3 | 349.0–400.6 | 248.5–270.1 | 0.4661–0.5505 | 14.2–30.7 |
| typst / bun | 3 / 3 / 3 | 520.8–528.5 | 83.0–116.2 | 0.7763–0.8524 | 1.3–40.3 |

The settled drift is the last ten post-call RSS median minus the first ten, measured within each process. It is not an estimated leak rate. Three processes give a repeatability check, not a population tail estimate or a universal bound. Original 30-process coverage remains in RETENTION-CURRENT.md. Detailed records, exact input agreement and raw-file hashes are retained in retention-repeat-summary.json; artifacts/driver provenance is in retention-repeat-receipt.json.

Supporting evidence: [retention-repeat-receipt.json](retention-repeat-receipt.json) · [retention-repeat-summary.json](retention-repeat-summary.json).
