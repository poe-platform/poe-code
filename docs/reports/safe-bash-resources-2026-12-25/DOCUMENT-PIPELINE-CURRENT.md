# Mixed document workflows — interim

A complete workflow runs in one process and one memory filesystem. The office route converts Markdown → DOCX using Pandoc, DOCX → PDF using LibreOffice, and PDF → page images using MuPDF. The Typst route compiles Typst → PDF and renders every page using MuPDF. Actual process peaks include overlapping runtime caches and intermediate files; separate library peaks are never added.

Both sources encode the same 40 or 160 numbered sections, with bold, italic and code content. Every expected phrase is checked in DOCX/PDF, and every rendered page is compared against native MuPDF at 96 dpi using Pillow. Different pagination is reported explicitly. These are different document-authoring routes, not proof that Typst can replace arbitrary office-file conversion.

Cells show whole-process peak RSS range / median CPU, rendered page count and valid / attempted cold trials. Fewer than ten trials is provisional.

| Runtime / sections | Pandoc → LibreOffice → MuPDF | Typst → MuPDF |
|---|---:|---:|
| node / 40 | 1572.0–1626.3 MiB / 6.141 s; 4 pages (10/10) | 297.6–314.3 MiB / 1.061 s; 3 pages (10/10) |
| node / 160 | 1603.2–1631.2 MiB / 6.803 s; 15 pages (10/10) | 306.6–399.2 MiB / 1.663 s; 10 pages (10/10) |
| bun / 40 | 2219.5–2276.5 MiB / 7.241 s; 4 pages (10/10) | 350.9–407.2 MiB / 1.193 s; 3 pages (10/10) |
| bun / 160 | 2249.4–2314.8 MiB / 8.378 s; 15 pages (10/10) | 415.7–504.7 MiB / 1.963 s; 10 pages (10/10) |

## Twenty complete workflows in one process

Each row below is one diagnostic process. After each pipeline, outputs are captured and removed from SafeFS; there is a 250 ms pause. After the session, command and filesystem handles are dropped and the process idles for 2.5 seconds without forced GC. This is observed retention, not leak proof or a release guarantee.

| Runtime / workflow | Process peak RSS | First five / last five settled RSS | After session idle | First / later-call median CPU |
|---|---:|---:|---:|---:|
| node / office | 1982.2 MiB | 1341.1 / 1540.3 MiB | 1360.0 MiB | 5.495 / 4.141 s |
| node / typst | 452.0 MiB | 399.0 / 412.4 MiB | 412.5 MiB | 0.823 / 0.609 s |
| bun / office | 2439.0 MiB | 1323.2 / 1367.7 MiB | 1312.2 MiB | 6.584 / 5.226 s |
| bun / typst | 573.4 MiB | 336.4 / 364.2 MiB | 349.6 MiB | 1.055 / 0.823 s |

Published artifacts and exact source/fixture hashes are in document-pipeline-receipt.json and document-pipeline-fixture-receipt.json. Logical reservation release is checked after every stage; it does not imply physical RSS returns to baseline. A separate sampled 4 GiB collector stop limit applies; interrupted runs would remain explicit failures.

Supplemental layout validation checked 16 retained PDFs and 128 pages: all character quads stayed within page bounds with a one-point tolerance. An off-page negative control was rejected. Office defaults use Letter pages; Typst defaults use A4. This applies to this Latin-text fixture; the separate RICHDOC-CURRENT.md records a multilingual default-rendering failure.

Supporting evidence: [document-pipeline-fixture-receipt.json](document-pipeline-fixture-receipt.json) · [document-pipeline-receipt.json](document-pipeline-receipt.json).
