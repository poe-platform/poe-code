# Optional Python libraries: adjacent native and WASM pairs — interim

Updated 2026-12-25T03:36:36.598630+00:00. 360 successful and 0 failed cold attempts; 180 complete successful pairs. Native qualification has finished for 18/18 profiles, with 0 failures. Planned: ten pairs per qualified profile. Fewer than ten pairs remains provisional.

Each library row performs the same work with the same direct library versions and CPython 3.14.2. Native and Pyodide are launched adjacently in shuffled order under the benchmark lock. This table contains only the new paired cohort; the [earlier separate cohorts](PYTHON-LIBRARIES-CURRENT.md) remain available as references.

Cells show **whole-process kernel peak RSS range MiB / median user + system CPU seconds (successful/attempted)**. Ratios are medians of individual paired Pyodide ÷ native ratios, not ratios of unrelated medians. Below one means lower measured resource use by Pyodide.

| Library selection | Native CPython 3.14.2 | Pyodide 314.0.6 · Node 26.15 | Paired RSS ratio | Paired CPU ratio |
|---|---:|---:|---:|---:|
| cffi | 21.7–22.3 / 0.0860 (10/10; target 10) | 243.3–303.5 / 2.9654 (10/10; target 10) | 12.159 (10/10) | 33.969 (10/10) |
| cryptography | 24.3–24.8 / 0.0330 (10/10; target 10) | 326.7–385.1 / 3.0705 (10/10; target 10) | 14.006 (10/10) | 92.498 (10/10) |
| defusedxml | 19.6–20.0 / 0.0442 (10/10; target 10) | 239.7–288.1 / 2.8811 (10/10; target 10) | 13.778 (10/10) | 64.818 (10/10) |
| etXmlfile | 18.3–18.9 / 0.0380 (10/10; target 10) | 243.1–296.4 / 2.7377 (10/10; target 10) | 14.277 (10/10) | 74.518 (10/10) |
| fonttools | 32.0–32.5 / 0.2185 (10/10; target 10) | 267.4–319.5 / 3.2630 (10/10; target 10) | 9.201 (10/10) | 15.330 (10/10) |
| fpdf2 | 65.8–67.4 / 0.9142 (10/10; target 10) | 322.1–368.6 / 4.9317 (10/10; target 10) | 5.244 (10/10) | 5.206 (10/10) |
| lxml | 22.6–23.3 / 0.0345 (10/10; target 10) | 301.6–344.3 / 3.0556 (10/10; target 10) | 13.753 (10/10) | 91.614 (10/10) |
| msoffcryptoTool | 31.9–32.6 / 0.3124 (10/10; target 10) | 310.2–378.8 / 3.5896 (10/10; target 10) | 10.777 (10/10) | 11.735 (10/10) |
| olefile | 19.8–20.1 / 0.0654 (10/10; target 10) | 240.2–295.0 / 2.8013 (10/10; target 10) | 13.979 (10/10) | 44.538 (10/10) |
| openpyxl | 39.9–41.1 / 0.2971 (10/10; target 10) | 286.4–327.5 / 3.3902 (10/10; target 10) | 7.632 (10/10) | 11.580 (10/10) |
| pillow | 29.0–29.6 / 0.1472 (10/10; target 10) | 269.0–325.8 / 3.0901 (10/10; target 10) | 10.346 (10/10) | 21.637 (10/10) |
| pycparser | 21.4–22.0 / 0.0764 (10/10; target 10) | 257.8–284.9 / 2.8587 (10/10; target 10) | 12.202 (10/10) | 37.226 (10/10) |
| pypdf | 73.5–74.9 / 0.4138 (10/10; target 10) | 276.1–328.7 / 3.5926 (10/10; target 10) | 4.122 (10/10) | 8.635 (10/10) |
| pythonDocx | 39.2–39.8 / 0.1657 (10/10; target 10) | 290.7–370.2 / 3.4390 (10/10; target 10) | 8.764 (10/10) | 20.310 (10/10) |
| six | 17.1–17.4 / 0.0220 (10/10; target 10) | 255.6–285.1 / 2.7116 (10/10; target 10) | 15.575 (10/10) | 123.199 (10/10) |
| typingExtensions | 22.6–23.0 / 0.0431 (10/10; target 10) | 227.3–292.2 / 2.7766 (10/10; target 10) | 11.303 (10/10) | 60.091 (10/10) |
| xlsxwriter | 37.0–37.4 / 0.1725 (10/10; target 10) | 273.4–308.5 / 3.2725 (10/10; target 10) | 7.780 (10/10) | 18.648 (10/10) |
| all | 122.2–123.6 / 1.9780 (10/10; target 10) | 528.2–576.8 / 7.8339 (10/10; target 10) | 4.442 (10/10) | 3.980 (10/10) |

Native CPython uses private host files. Pyodide uses the supplied SafeFS bridge and a command worker with the previously qualified explicit trusted-runtime override. Native costs exclude a Node host and that bridge. Matching versions and source work do not isolate WASM overhead, prove equivalent isolation, or establish production budget enforcement. Ten of the 17 direct wheel archives are byte-identical; seven differ by platform build.

The all profile performs all individual tasks in one process. Its peak is measured, never calculated by adding the individual rows. Existing validators check produced images, documents and other artifacts after process exit; assertion-only workloads retain their original exact assertions. Encrypted XLSX re-encryption is a same-implementation roundtrip, not general Office interoperability evidence.

Failures and unpaired successful attempts remain in python-paired-summary.json but never enter paired ratios. Complete per-round ratios, run keys and shuffled execution order are preserved there. python-paired-receipt.json hashes both drivers, source jobs, validators, original artifact receipts, observer and launcher. Native interpreter/wheel hashes and AST path-only equivalence are linked from the earlier Python comparison.

Supporting evidence: [python-paired-receipt.json](python-paired-receipt.json).
