# Repeated-use memory — interim

Updated 2026-12-24T23:43:25.951995+00:00. 30/30 finished processes qualified; 0 of the 30 package/runtime processes remain running or queued. All metrics below are observed values for the recorded workloads, not universal ceilings.

Each process performs 100 calls with 250 ms between calls and independently validates all 100 outputs. It removes outputs from SafeFS and drops session handles before an extended idle sequence. No forced garbage collection. Worker creation may still happen per call.

| Package / runtime | Process peak RSS | First 10 settled RSS median | Last 10 settled RSS median | After handles dropped | After extended idle | First / later-call median CPU |
|---|---:|---:|---:|---:|---:|---:|
| 7zip / bun | 165.3 MiB | 106.1 MiB | 116.4 MiB | 113.9 MiB | 92.2 MiB | 0.2774 / 0.1851 s |
| 7zip / node | 186.5 MiB | 134.6 MiB | 170.3 MiB | 170.3 MiB | 104.9 MiB | 0.1874 / 0.1351 s |
| duckdb / bun | 828.7 MiB | 417.1 MiB | 497.8 MiB | 491.9 MiB | 332.2 MiB | 2.0304 / 1.1557 s |
| duckdb / node | 732.3 MiB | 452.7 MiB | 520.8 MiB | 520.7 MiB | 520.7 MiB | 1.4308 / 0.9577 s |
| ffmpeg / bun | 376.0 MiB | 211.6 MiB | 296.9 MiB | 300.8 MiB | 288.6 MiB | 0.5728 / 0.2553 s |
| ffmpeg / node | 386.7 MiB | 260.5 MiB | 296.5 MiB | 297.3 MiB | 221.0 MiB | 0.4019 / 0.1778 s |
| fontconfig / bun | 83.0 MiB | 69.6 MiB | 76.6 MiB | 75.8 MiB | 72.1 MiB | 0.0600 / 0.0249 s |
| fontconfig / node | 106.2 MiB | 91.9 MiB | 91.3 MiB | 91.0 MiB | 84.7 MiB | 0.0505 / 0.0215 s |
| imagemagick / bun | 405.2 MiB | 252.4 MiB | 244.2 MiB | 236.4 MiB | 184.1 MiB | 0.8290 / 0.2019 s |
| imagemagick / node | 354.2 MiB | 228.6 MiB | 281.5 MiB | 292.3 MiB | 204.8 MiB | 0.4931 / 0.1710 s |
| jq / bun | 117.5 MiB | 94.3 MiB | 97.1 MiB | 97.9 MiB | 84.5 MiB | 0.1048 / 0.0344 s |
| jq / node | 123.8 MiB | 105.9 MiB | 117.2 MiB | 117.3 MiB | 98.8 MiB | 0.0843 / 0.0289 s |
| libvips / bun | 337.6 MiB | 161.9 MiB | 248.3 MiB | 263.3 MiB | 211.7 MiB | 0.5451 / 0.3205 s |
| libvips / node | 310.6 MiB | 218.2 MiB | 260.4 MiB | 260.4 MiB | 177.4 MiB | 0.3474 / 0.2302 s |
| mupdf / bun | 293.9 MiB | 179.8 MiB | 218.1 MiB | 180.8 MiB | 161.2 MiB | 0.3961 / 0.1866 s |
| mupdf / node | 260.1 MiB | 177.3 MiB | 231.6 MiB | 231.2 MiB | 164.0 MiB | 0.2562 / 0.1298 s |
| pandoc / bun | 988.6 MiB | 676.2 MiB | 676.9 MiB | 675.5 MiB | 85.0 MiB | 2.3334 / 0.3871 s |
| pandoc / node | 415.3 MiB | 307.8 MiB | 305.7 MiB | 308.7 MiB | 284.9 MiB | 1.5224 / 0.4276 s |
| poppler / bun | 300.3 MiB | 178.5 MiB | 190.5 MiB | 179.2 MiB | 156.6 MiB | 0.9689 / 0.6762 s |
| poppler / node | 237.4 MiB | 175.1 MiB | 212.9 MiB | 212.9 MiB | 174.8 MiB | 0.7468 / 0.5855 s |
| qpdf / bun | 119.3 MiB | 96.3 MiB | 111.1 MiB | 109.9 MiB | 96.7 MiB | 0.1138 / 0.0407 s |
| qpdf / node | 153.5 MiB | 104.9 MiB | 142.9 MiB | 143.6 MiB | 126.9 MiB | 0.0925 / 0.0336 s |
| soffice / bun | 1842.1 MiB | 620.7 MiB | 659.9 MiB | 634.0 MiB | 363.2 MiB | 4.5037 / 4.3626 s |
| soffice / node | 1811.6 MiB | 1150.3 MiB | 1250.5 MiB | 1075.0 MiB | 1074.7 MiB | 2.9876 / 2.9732 s |
| sox / bun | 110.7 MiB | 81.5 MiB | 94.1 MiB | 95.2 MiB | 78.6 MiB | 0.0756 / 0.0321 s |
| sox / node | 126.9 MiB | 101.8 MiB | 118.0 MiB | 121.8 MiB | 92.9 MiB | 0.0583 / 0.0253 s |
| typst / bun | 528.5 MiB | 252.8 MiB | 293.1 MiB | 280.4 MiB | 83.0 MiB | 0.8434 / 0.7763 s |
| typst / node | 367.1 MiB | 239.3 MiB | 270.0 MiB | 270.1 MiB | 270.1 MiB | 0.5458 / 0.4661 s |
| xmllint / bun | 100.0 MiB | 85.0 MiB | 88.6 MiB | 86.7 MiB | 80.4 MiB | 0.0747 / 0.0280 s |
| xmllint / node | 120.1 MiB | 96.7 MiB | 110.6 MiB | 111.0 MiB | 90.4 MiB | 0.0685 / 0.0223 s |

The extended-idle column is approximately 32 seconds after handles were dropped, or 32.5 seconds after disposal. The exact elapsed times are recorded per process in retention-current.json; retention-idle-label-correction.json preserves the evidence for correcting the historical label. These are point-in-time physical RSS measurements. Cold/process maxima, logical reservations, WASM address space and JS heap are different quantities. Retention alone does not establish a leak; delayed garbage collection and allocator/module caches can retain or later release physical pages. All 100 per-call readings and idle observations are in retention-current.json.

Source: sustained-receipt.json and runs/sustained100-*/{result,qualification,samples}.json. Forced-GC diagnostics remain separately labeled in leaf-gc-summary.json.

Supporting evidence: [leaf-gc-summary.json](leaf-gc-summary.json) · [retention-current.json](retention-current.json) · [retention-idle-label-correction.json](retention-idle-label-correction.json) · [sustained-receipt.json](sustained-receipt.json).
