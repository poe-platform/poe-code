# Scaled text/JSON across Node, Bun and native Rust — interim

Every route processes the same fixture and is checked by the same complete independent oracle after process exit. Cold cells show kernel process peak RSS min–max MiB / median total CPU seconds, plus valid trial count. Text is approximately 64 KiB / 1 MiB / 16 MiB; JSON is 1k / 16k / 256k rows. This extends CORE-SCALED-CURRENT.md with Bun; original Node/native results are reused, not rerun or treated as additional trials.

| Command / scale | Published JS · Node | Published JS · Bun | Native Rust | Rust/WASM · Node | Rust/WASM · Bun |
|---|---:|---:|---:|---:|---:|
| grep / small | 90.9–93.6 / 0.1751 (n=10) | 56.7–64.4 / 0.1024 (n=10) | 14.3–22.3 / 0.0033 (n=10) | 220.6–230.9 / 0.3190 (n=10) | 354.0–385.5 / 0.5009 (n=10) |
| grep / medium | 101.1–106.4 / 0.2171 (n=10) | 73.4–80.9 / 0.1512 (n=10) | 15.3–24.5 / 0.0076 (n=10) | 232.8–234.5 / 0.3345 (n=10) | 351.7–399.9 / 0.5398 (n=10) |
| grep / large | 156.4–182.8 / 0.4089 (n=10) | 176.7–200.6 / 0.3936 (n=10) | 45.1–54.8 / 0.0730 (n=10) | 274.3–324.1 / 0.4122 (n=10) | 432.1–480.4 / 0.6161 (n=10) |
| sort / small | 86.8–88.3 / 0.1774 (n=10) | 67.8–69.9 / 0.1053 (n=10) | 13.8–22.6 / 0.0033 (n=10) | 221.0–226.5 / 0.3077 (n=10) | 352.6–384.9 / 0.4962 (n=10) |
| sort / medium | 101.0–105.1 / 0.2567 (n=10) | 85.9–94.5 / 0.1616 (n=10) | 18.7–27.0 / 0.0114 (n=10) | 236.6–241.8 / 0.3464 (n=10) | 355.7–390.1 / 0.5555 (n=10) |
| sort / large | 186.9–202.3 / 1.3231 (n=10) | 208.0–267.2 / 1.0184 (n=10) | Default filesystem-operation limit | Default filesystem-operation limit | Default filesystem-operation limit |
| sed / small | 91.8–100.3 / 0.1997 (n=10) | 63.3–66.2 / 0.1040 (n=10) | 14.3–19.8 / 0.0044 (n=10) | 220.5–240.8 / 0.3699 (n=10) | 350.2–395.1 / 0.5163 (n=10) |
| sed / medium | 109.0–124.5 / 0.2743 (n=10) | 99.2–107.3 / 0.2064 (n=10) | 18.6–24.0 / 0.0282 (n=10) | 246.9–249.9 / 0.4087 (n=10) | 360.5–426.9 / 0.7047 (n=10) |
| sed / large | 185.1–216.7 / 0.5918 (n=10) | 214.7–254.4 / 0.5049 (n=10) | 104.2–111.2 / 0.4320 (n=10) | 428.8–448.1 / 0.9006 (n=10) | 447.2–519.8 / 1.1592 (n=10) |
| jq / small | 97.7–124.7 / 0.2631 (n=10) | 87.5–92.1 / 0.1668 (n=10) | 15.4–23.8 / 0.0049 (n=10) | 220.8–230.7 / 0.3449 (n=10) | 349.4–389.0 / 0.5382 (n=10) |
| jq / medium | 163.3–181.8 / 0.6093 (n=10) | 187.2–208.9 / 0.6463 (n=10) | 28.9–33.9 / 0.0307 (n=10) | 239.0–241.5 / 0.4013 (n=10) | 354.1–401.4 / 0.6503 (n=10) |
| jq / large | 309.6–351.7 / 2.4770 (n=10) | 363.2–502.1 / 1.8882 (n=10) | 250.0–255.7 / 0.4429 (n=10) | 348.4–412.2 / 0.9484 (n=10) | 431.7–468.4 / 1.4480 (n=10) |
| gzip / small | 91.1–92.7 / 0.1734 (n=10) | 70.6–74.7 / 0.1112 (n=10) | 13.9–19.0 / 0.0037 (n=10) | 220.9–226.1 / 0.3052 (n=10) | 349.7–381.4 / 0.4986 (n=10) |
| gzip / medium | 93.2–95.6 / 0.1921 (n=10) | 77.6–88.0 / 0.1468 (n=10) | 16.8–21.7 / 0.0100 (n=10) | 231.9–233.8 / 0.3279 (n=10) | 354.3–390.0 / 0.5422 (n=10) |
| gzip / large | 164.1–192.6 / 0.3472 (n=10) | 157.2–179.4 / 0.3069 (n=10) | 69.0–77.1 / 0.1112 (n=10) | 274.4–342.7 / 0.5106 (n=10) | 434.6–502.0 / 0.7261 (n=10) |

Native Rust and Rust/WASM use the same frozen compatibility implementation and inputs. They are not full upstream CLI replacements. Default large Rust sort reaches its existing filesystem-operation ceiling; a separate larger-buffer profile succeeds and is reported in CORE-SCALED-CURRENT.md. No failure receives a successful memory cost.

## Fifty calls per process

Each cell below reports the range of **whole-process peaks** / median amortized CPU per call across up to three independently started processes. Each process executes and independently validates 50 medium-fixture operations, with a 250 ms pause between calls. Startup, input loading, output capture and cleanup are amortized, not removed. These are three process observations, not 150 cold trials. Incomplete cells remain marked.

| Command | Published JS · Node | Published JS · Bun | Native Rust | Rust/WASM · Node | Rust/WASM · Bun |
|---|---:|---:|---:|---:|---:|
| grep | 125.5–133.3 MiB / 0.0151 s (3/3 processes) | 90.5–94.1 MiB / 0.0180 s (3/3 processes) | 17.8–18.3 MiB / 0.0040 s (3/3 processes) | 236.4–236.9 MiB / 0.0156 s (3/3 processes) | 386.2–399.2 MiB / 0.0190 s (3/3 processes) |
| sort | 141.7–144.3 MiB / 0.0625 s (3/3 processes) | 104.2–106.0 MiB / 0.0388 s (3/3 processes) | 21.3–22.6 MiB / 0.0072 s (3/3 processes) | 243.4–244.4 MiB / 0.0279 s (3/3 processes) | 353.4–402.9 MiB / 0.0289 s (3/3 processes) |
| sed | 165.2–169.1 MiB / 0.0335 s (3/3 processes) | 118.6–131.2 MiB / 0.0285 s (3/3 processes) | 23.1–23.6 MiB / 0.0248 s (3/3 processes) | 249.5–250.5 MiB / 0.0422 s (3/3 processes) | 359.4–410.5 MiB / 0.0445 s (3/3 processes) |
| jq | 313.6–353.1 MiB / 0.1465 s (3/3 processes) | 200.5–204.8 MiB / 0.1207 s (3/3 processes) | 31.4–32.0 MiB / 0.0226 s (3/3 processes) | 249.5–254.6 MiB / 0.0427 s (3/3 processes) | 376.4–402.2 MiB / 0.0473 s (3/3 processes) |
| gzip | 107.4–128.6 MiB / 0.0183 s (3/3 processes) | 89.0–93.4 MiB / 0.0147 s (3/3 processes) | 19.5–19.9 MiB / 0.0060 s (3/3 processes) | 239.5–260.3 MiB / 0.0217 s (3/3 processes) | 383.9–396.6 MiB / 0.0250 s (3/3 processes) |

The machine-readable summary includes first/last five settled RSS readings for each process. Session handles still exist at those points. This harness does not establish post-handle-drop release or a leak; use RETENTION-CURRENT.md for the separate 100-call engine study with dropped handles. Native phase CPU uses coarse 10 ms ticks, so only precise kernel total CPU is compared here. Bun sampled clock-aligned phase peaks remain excluded.

Receipts: core-scaled-run-receipt.json, core-bun-repeat-receipt.json and bun-core-harness-correction.json. Every output is checked against full expected grep/sort/sed/jq values or independently decompressed gzip bytes.

Supporting evidence: [bun-core-harness-correction.json](bun-core-harness-correction.json) · [core-bun-repeat-receipt.json](core-bun-repeat-receipt.json) · [core-scaled-run-receipt.json](core-scaled-run-receipt.json).
