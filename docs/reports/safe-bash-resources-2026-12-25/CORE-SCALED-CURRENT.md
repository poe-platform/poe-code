# Text and JSON scaling across implementations — interim

The same exact fixtures and command arguments run through the published JS command, native Rust and Rust/WASM. Each successful output passes an independent full-output oracle after the measured process exits. Reference sorting, decompression, JSON expected-value computation and cryptographic hashes are outside every measured engine. This differs from the original validation-inclusive harness and must not be pooled with it.

Cells show process peak RSS min–max MiB / median CPU seconds (valid / attempted cold trials). Counts below ten are provisional.

| Command / scale | Published JS route · Node | Native Rust | Rust/WASM · Node |
|---|---:|---:|---:|
| grep / small | 90.9–93.6 / 0.1751 (valid 10/10) | 14.3–22.3 / 0.0033 (valid 10/10) | 220.6–230.9 / 0.3190 (valid 10/10) |
| grep / medium | 101.1–106.4 / 0.2171 (valid 10/10) | 15.3–24.5 / 0.0076 (valid 10/10) | 232.8–234.5 / 0.3345 (valid 10/10) |
| grep / large | 156.4–182.8 / 0.4089 (valid 10/10) | 45.1–54.8 / 0.0730 (valid 10/10) | 274.3–324.1 / 0.4122 (valid 10/10) |
| sort / small | 86.8–88.3 / 0.1774 (valid 10/10) | 13.8–22.6 / 0.0033 (valid 10/10) | 221.0–226.5 / 0.3077 (valid 10/10) |
| sort / medium | 101.0–105.1 / 0.2567 (valid 10/10) | 18.7–27.0 / 0.0114 (valid 10/10) | 236.6–241.8 / 0.3464 (valid 10/10) |
| sort / large | 186.9–202.3 / 1.3231 (valid 10/10) | Default filesystem-operation limit reached | Default filesystem-operation limit reached |
| sed / small | 91.8–100.3 / 0.1997 (valid 10/10) | 14.3–19.8 / 0.0044 (valid 10/10) | 220.5–240.8 / 0.3699 (valid 10/10) |
| sed / medium | 109.0–124.5 / 0.2743 (valid 10/10) | 18.6–24.0 / 0.0282 (valid 10/10) | 246.9–249.9 / 0.4087 (valid 10/10) |
| sed / large | 185.1–216.7 / 0.5918 (valid 10/10) | 104.2–111.2 / 0.4320 (valid 10/10) | 428.8–448.1 / 0.9006 (valid 10/10) |
| jq / small | 97.7–124.7 / 0.2631 (valid 10/10) | 15.4–23.8 / 0.0049 (valid 10/10) | 220.8–230.7 / 0.3449 (valid 10/10) |
| jq / medium | 163.3–181.8 / 0.6093 (valid 10/10) | 28.9–33.9 / 0.0307 (valid 10/10) | 239.0–241.5 / 0.4013 (valid 10/10) |
| jq / large | 309.6–351.7 / 2.4770 (valid 10/10) | 250.0–255.7 / 0.4429 (valid 10/10) | 348.4–412.2 / 0.9484 (valid 10/10) |
| gzip / small | 91.1–92.7 / 0.1734 (valid 10/10) | 13.9–19.0 / 0.0037 (valid 10/10) | 220.9–226.1 / 0.3052 (valid 10/10) |
| gzip / medium | 93.2–95.6 / 0.1921 (valid 10/10) | 16.8–21.7 / 0.0100 (valid 10/10) | 231.9–233.8 / 0.3279 (valid 10/10) |
| gzip / large | 164.1–192.6 / 0.3472 (valid 10/10) | 69.0–77.1 / 0.1112 (valid 10/10) | 274.4–342.7 / 0.5106 (valid 10/10) |

Text inputs contain complete ASCII lines and are approximately 64 KiB, 1 MiB and 16 MiB. JSON inputs have 1,000, 16,000 and 256,000 rows. Exact byte counts and hashes are in core-scaled-fixture-receipt.json. Source buffers stay alive throughout each run. Compressed bytes may differ; every gzip output is independently decoded to the entire source.

Default Rust sort stops on the 16 MiB, 466,033-line case at 100,000 filesystem operations. This is a configured resource limit, not an OOM or successful low-memory result. The frozen implementation defaults to an 8 MiB sort buffer, uses quarter-size batches and merges temporary files. The separate --buffer-size=512M profile below keeps the same input and filesystem-operation limit. Actual process peaks determine its memory cost.

| Explicit 512 MiB buffer hint · 16 MiB sort | Peak RSS range MiB / median CPU seconds |
|---|---:|
| leaf | 186.9–189.9 / 1.0984 (valid 10/10) |
| native | 119.1–119.8 / 0.1328 (valid 10/10) |
| rust-wasm-clean | 414.5–438.6 / 0.5508 (valid 10/10) |

A buffer hint is not physical RSS. This profile changes configuration, using the same frozen engine binary. The default-budget failures remain recorded. Negative controls reject incorrect grep counts, unsorted or replaced text, incorrect JSON values and valid gzip containing the wrong bytes.

Supporting evidence: [core-scaled-fixture-receipt.json](core-scaled-fixture-receipt.json).
