# Core comparison with validation outside the measured process — interim

800 of 800 planned cold trials have passed; 80 of 80 cells have ten valid results. Cells below ten remain provisional. Each cell reports whole-process peak RSS min–max MiB / median user + system CPU seconds.

| Library / command | Published JS/TS · Node | Published JS/TS · Bun | Native Rust | Rust/WASM · Node | Rust/WASM · Bun |
|---|---:|---:|---:|---:|---:|
| grep | 92.8–97.2 / 0.1838 (10/10) | 59.2–66.8 / 0.1010 (10/10) | 14.3–16.8 / 0.0038 (10/10) | 221.3–231.8 / 0.3285 (10/10) | 332.7–386.9 / 0.5127 (10/10) |
| sort | 90.3–93.8 / 0.1814 (10/10) | 61.3–72.4 / 0.1060 (10/10) | 13.3–16.4 / 0.0038 (10/10) | 221.5–227.2 / 0.3014 (10/10) | 352.7–392.6 / 0.5058 (10/10) |
| awk | 95.6–98.6 / 0.1995 (10/10) | 67.2–70.7 / 0.1201 (10/10) | 13.5–16.6 / 0.0055 (10/10) | 222.2–230.0 / 0.3420 (10/10) | 335.7–382.3 / 0.5687 (10/10) |
| sed | 95.6–102.9 / 0.1998 (10/10) | 63.9–69.3 / 0.1116 (10/10) | 14.5–17.1 / 0.0065 (10/10) | 221.8–240.3 / 0.3677 (10/10) | 355.1–420.9 / 0.6345 (10/10) |
| jq | 108.1–123.4 / 0.2499 (10/10) | 85.0–95.3 / 0.1709 (10/10) | 15.1–18.7 / 0.0048 (10/10) | 222.0–231.8 / 0.3499 (10/10) | 346.0–390.6 / 0.5415 (10/10) |
| base64 | 88.1–90.7 / 0.1580 (10/10) | 62.2–70.6 / 0.0914 (10/10) | 13.7–16.0 / 0.0038 (10/10) | 221.7–228.8 / 0.3049 (10/10) | 344.7–379.6 / 0.5090 (10/10) |
| gzip | 92.5–94.6 / 0.1849 (10/10) | 68.4–74.4 / 0.1139 (10/10) | 14.0–17.1 / 0.0039 (10/10) | 221.5–228.6 / 0.3082 (10/10) | 365.5–380.5 / 0.5108 (10/10) |
| zstd | 96.6–99.6 / 0.2271 (10/10) | 81.2–87.7 / 0.1500 (10/10) | 12.9–16.6 / 0.0037 (10/10) | 221.5–229.4 / 0.3081 (10/10) | 349.1–391.5 / 0.5095 (10/10) |
| pandoc | 326.3–336.5 / 1.2052 (10/10) | 219.8–286.2 / 1.0358 (10/10) | 36.1–38.5 / 0.0327 (10/10) | 221.4–262.2 / 0.4999 (10/10) | 352.9–442.6 / 0.7872 (10/10) |
| soffice | 404.8–475.3 / 2.9349 (10/10) | 442.3–530.0 / 3.4707 (10/10) | 15.3–19.6 / 0.0045 (10/10) | 221.3–231.5 / 0.3270 (10/10) | 353.8–384.0 / 0.5222 (10/10) |
| qpdf | 155.2–167.4 / 0.3048 (10/10) | 151.9–167.3 / 0.3412 (10/10) | 16.6–19.2 / 0.0041 (10/10) | 220.5–228.0 / 0.3102 (10/10) | 357.6–384.0 / 0.5031 (10/10) |
| imagemagick | 390.4–428.1 / 4.6919 (10/10) | 378.4–525.8 / 3.4248 (10/10) | 41.0–43.5 / 0.0451 (10/10) | 266.6–283.9 / 0.4206 (10/10) | 391.9–420.6 / 0.6503 (10/10) |
| pdftoppm | 224.7–244.5 / 0.9374 (10/10) | 217.0–300.9 / 1.4338 (10/10) | 22.7–26.7 / 0.1113 (10/10) | 221.0–244.1 / 0.5075 (10/10) | 355.9–396.3 / 0.7365 (10/10) |
| ffmpeg | 306.5–334.3 / 1.2512 (10/10) | 155.4–182.4 / 0.6482 (10/10) | 15.7–17.9 / 0.0050 (10/10) | 221.4–242.5 / 0.3514 (10/10) | 357.1–384.2 / 0.5134 (10/10) |
| sox | 261.6–283.1 / 0.9491 (10/10) | 104.2–116.9 / 0.3817 (10/10) | 14.7–16.7 / 0.0160 (10/10) | 221.0–232.4 / 0.3450 (10/10) | 360.2–390.6 / 0.5298 (10/10) |
| csvkit | 222.8–236.1 / 3.9050 (10/10) | 182.5–199.1 / 2.7911 (10/10) | 18.1–21.6 / 0.0149 (10/10) | 221.3–235.6 / 0.3674 (10/10) | 324.3–400.7 / 0.5883 (10/10) |

Inputs, engine binaries and command options match the frozen core tasks. The derived drivers save outputs without computing semantic references, decompressing results or hashing outputs inside the measured process. External validators check complete text/query values, compression round trips, all CSV scalar statistics, document structure and image/audio outputs. Output capture, input copying, filesystem snapshots, artifact writing and cleanup are still part of the measured process.

The PDF raster workload now exports and checks every page for native Rust as well as the other routes. The comparison tolerates at most one blank pixel at the right/bottom canvas edge, without scaling or shifting content. Every text-line band on all three pages must retain the reference foreground geometry. A deliberately erased final line fails this check.

These columns describe deployment routes rather than pure implementation languages. Published JavaScript commands can call native or WASM engines. Native Rust runs as a standalone process with no Node host or integration bridge and supports a compatibility subset; its office conversion has known layout/pagination differences. Passing this fixture does not establish complete upstream option or rendering parity.

The original core figures are preserved separately because their in-process semantic assertions were timed. These new trials have a cleaner CPU boundary, but differences between historical and current cohorts also include host conditions. No universal validation-overhead subtraction is applied.

Evidence: core-external-preparation.json, core-external-qualification-receipt.json, core-external-cold-receipt.json, core-external-cases.json and core-external-summary.json.

Supporting evidence: [core-external-cases.json](core-external-cases.json) · [core-external-cold-receipt.json](core-external-cold-receipt.json) · [core-external-preparation.json](core-external-preparation.json) · [core-external-qualification-receipt.json](core-external-qualification-receipt.json).
