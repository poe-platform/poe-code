# Additional implementation candidates — interim comparison

This table has 58 capability/workload rows. The historical npm inventories below identify 51 exact artifacts; later dataframe/native/official-wheel receipts are additional. Rows, artifacts, libraries and independently measured engines are different counts. Each populated cell has ten validated cold processes.
Audit remains active through 2026-12-25 16:36:17 UTC. These are measured engine candidates, not production integrations or final inclusion recommendations. No core registrations have changed.

Compression/SQLite and original media costs below use the completed corrected candidate-v2/media-v2 cohorts: 84 cells × ten fresh processes, 830 validated successes and ten zstd-codec Simple failures. The exact saved dependency lock and corrected C wait4 launcher are pinned in candidate-v2-receipt.json. Historical results remain in CANDIDATES-EARLY.md and are not pooled with these repeats. The SHA-256 row now uses the separate completed 180-trial [native/JavaScript/WASM comparison](HASH-CURRENT.md), including noble hashes. Its native reference digest is calculated inside each process before candidate work; total CPU includes this reference work. Earlier SHA measurements remain separate.

Cells show maximum whole-process RSS and median process CPU across ten validated cold trials. Startup, input preparation and in-process checks are included. Every trial runs its recorded driver checks. Codec trials use same-family round trips; separate saved-output qualification uses a native decoder. PDFium checks every expected text line and nonblank page rasters. External checks are outside measured processes, and their coverage must not be assumed identical across cohorts. A dash means this cohort has no corresponding measurement. Native engines hosted by Node/Python include that host; native Rust command measurements are in MATRIX-CURRENT.md.

| Library / task | Native engine and host | JavaScript / asm.js | WASM engine on Node |
|---|---:|---:|---:|
| Gzip · 1 MiB text | 61.3 MiB / 0.0386 s (n=10) | 74.2 MiB / 0.1228 s (n=10) | — |
| Zstd · 1 MiB text · bokuweb | 62.8 MiB / 0.0356 s (n=10) | — | 79.2 MiB / 0.0709 s (n=10) |
| Zstd · 1 MiB text · zstd-codec Simple | 62.8 MiB / 0.0356 s (n=10) | — | 79.9 MiB / 0.0776 s (n=10) |
| Brotli · 1 MiB text | 62.9 MiB / 0.0430 s (n=10) | — | 87.7 MiB / 0.0894 s (n=10) |
| SQLite · 10k rows · sql.js | 53.1 MiB / 0.0325 s (n=10) | 102.9 MiB / 0.3629 s (n=10) | 82.8 MiB / 0.1376 s (n=10) |
| SQLite · 10k rows · official WASM | 53.1 MiB / 0.0325 s (n=10) | — | 85.2 MiB / 0.1520 s (n=10) |
| SQLite · 10k rows · wa-sqlite | 53.1 MiB / 0.0325 s (n=10) | — | 86.5 MiB / 0.1507 s (n=10) |
| PNG encode+decode · 1024×768 | 44.2 MiB / 0.0948 s (n=10) | — | 90.7 MiB / 0.1269 s (n=10) |
| JPEG encode+decode · 1024×768 | 44.9 MiB / 0.0812 s (n=10) | — | 94.3 MiB / 0.1497 s (n=10) |
| WEBP encode+decode · 1024×768 | 44.7 MiB / 0.1076 s (n=10) | — | 101.4 MiB / 0.1889 s (n=10) |
| AVIF encode+decode · 1024×768 | 66.7 MiB / 0.1570 s (n=10) | — | 179.3 MiB / 0.8111 s (n=10) |
| SHA-256 · 16 MiB | 70.1 MiB / 0.0487 s (n=10) | 79.0 MiB / 0.1067 s (n=10) | 82.6 MiB / 0.0930 s (n=10) |
| Regex captures · 1 MiB · Oniguruma | 56.5 MiB / 0.0309 s (n=10) | — | 88.7 MiB / 0.1176 s (n=10) |
| Regex captures · 1 MiB · RE2 per line | 56.5 MiB / 0.0309 s (n=10) | — | 77.2 MiB / 0.1664 s (n=10) |
| PDFium · 3-page PDF | — | — | 95.9 MiB / 0.1568 s (n=10) |
| Tesseract · short English phrase | — | — | 138.2 MiB / 0.3343 s (n=10) |
| Lua · allocate/sum 1M integers | — | 398.9 MiB / 0.9290 s (n=10) | 97.7 MiB / 0.0930 s (n=10) |
| JavaScript · allocate/sum 1M integers | 65.4 MiB / 0.0556 s (n=10) | — | 78.6 MiB / 0.1733 s (n=10) |
| Python · allocate/sum 1M integers · Pyodide | 49.2 MiB / 0.0373 s (n=10) | — | 238.8 MiB / 1.8991 s (n=10) |
| Python · allocate/sum 1M integers · MicroPython 16 MiB heap | 49.2 MiB / 0.0373 s (n=10) | — | 99.1 MiB / 0.3315 s (n=10) |
| resvg · medium fixture | — | — | 93.8 MiB / 0.1281 s (n=10) |
| libarchive · medium fixture | — | — | 106.5 MiB / 0.1185 s (n=10) |
| tree-sitter · medium fixture | — | — | 87.4 MiB / 0.1421 s (n=10) |
| graphviz · medium fixture | — | — | 87.3 MiB / 0.1433 s (n=10) |
| harfbuzz · medium fixture | — | — | 73.3 MiB / 0.0671 s (n=10) |
| zxing · medium fixture | — | — | 68.6 MiB / 0.0555 s (n=10) |
| PGlite · insert/index/group 10k rows | — | — | 795.1 MiB / 1.9341 s (n=10) |
| Ghostscript · rewrite 3-page PDF | — | — | 135.9 MiB / 0.2949 s (n=10) |
| ImageMagick Q8 wasm32 · resize 1600×1200 PPM | — | — | 181.5 MiB / 0.4088 s (n=10) |
| qpdf 11 · linearize 3-page PDF | — | — | 70.8 MiB / 0.0733 s (n=10) |
| JPEG XL encoding · 512×384 · native BLAS=1 | 45.9 MiB / 0.0891 s (n=10) | — | 122.4 MiB / 0.2089 s (n=10) |
| LZ4 frame round trip · 1 MiB text | 16.7 MiB / 0.0239 s (n=10) | 61.1 MiB / 0.0432 s (n=10) | 65.7 MiB / 0.0422 s (n=10) |
| XML parsing + scalar XPath · 10k items | 36.7 MiB / 0.0598 s (n=10) | 342.0 MiB / 10.9681 s (n=10) | 85.5 MiB / 0.1350 s (n=10) |
| XZ CRC64 decode · 1 MiB text · C/WASM | 17.2 MiB / 0.0313 s (n=10) | — | 64.1 MiB / 0.0405 s (n=10) |
| XZ CRC64 decode · 1 MiB text · Rust/WASM default | 17.2 MiB / 0.0313 s (n=10) | — | 84.1 MiB / 0.0631 s (n=10) |
| bzip2 decode · 1 MiB text · default | 19.6 MiB / 0.0352 s (n=10) | 67.5 MiB / 0.0743 s (n=10) | 73.5 MiB / 0.0613 s (n=10) |
| bzip2 decode · 1 MiB text · small workspace | 19.6 MiB / 0.0352 s (n=10) | 67.5 MiB / 0.0743 s (n=10) | 72.3 MiB / 0.0901 s (n=10) |
| OpenPGP MDC decrypt · 1 MiB UTF-8 · Java JS vs Java WASM | — | 119.6 MiB / 1.1974 s (n=10) | 125.6 MiB / 0.2427 s (n=10) |
| OpenPGP MDC decrypt · 1 MiB UTF-8 · OpenPGP.js vs Java WASM | — | 87.2 MiB / 0.0801 s (n=10) | 125.6 MiB / 0.2427 s (n=10) |
| OpenPGP MDC decrypt · 1 MiB UTF-8 · OpenPGP.js vs .NET WASM | — | 87.2 MiB / 0.0801 s (n=10) | 150.8 MiB / 0.9303 s (n=10) |
| OpenPGP files · 16 MiB · sq vs JS whole | 105.4 MiB / 0.1363 s (n=10) | 300.5 MiB / 0.2270 s (n=10) | — |
| OpenPGP files · 16 MiB · sq vs JS stream | 105.4 MiB / 0.1363 s (n=10) | 201.6 MiB / 0.2178 s (n=10) | — |
| OpenPGP binary · 16 MiB random · sq vs JS buffer | 78.0 MiB / 0.0504 s (n=10) | 136.0 MiB / 0.1306 s (n=10) | — |
| OpenPGP binary · 16 MiB random · sq vs JS stream | 78.0 MiB / 0.0504 s (n=10) | 136.4 MiB / 0.1953 s (n=10) | — |
| Lua sorting · 16,384 records | 4.3 MiB / 0.0065 s (n=10) | 103.9 MiB / 0.2743 s (n=10) | 74.7 MiB / 0.0824 s (n=10) |
| Lua pattern transform · 16,384 records | 5.8 MiB / 0.0141 s (n=10) | 131.6 MiB / 0.4243 s (n=10) | 78.0 MiB / 0.1052 s (n=10) |
| Lua coroutines · 16,384 records | 4.6 MiB / 0.0070 s (n=10) | 104.2 MiB / 0.3238 s (n=10) | 77.4 MiB / 0.1083 s (n=10) |
| Lua to JavaScript callbacks · 16,384 records | — | 106.9 MiB / 0.2654 s (n=10) | 76.6 MiB / 0.1361 s (n=10) |
| CSV grouping · medium · Pandas / Arquero | 94.3 MiB / 1.8825 s (n=10) | 134.0 MiB / 0.2058 s (n=10) | 418.1 MiB / 4.9662 s (n=10) |
| CSV grouping · large · Pandas / Arquero | 147.7 MiB / 2.0736 s (n=10) | 560.5 MiB / 1.0365 s (n=10) | 493.9 MiB / 5.3769 s (n=10) |
| CSV grouping · medium · Polars Rust / Arquero | 71.8 MiB / 0.3037 s (n=10) | 134.0 MiB / 0.2058 s (n=10) | 726.0 MiB / 3.9408 s (n=10) |
| CSV grouping · large · Polars Rust / Arquero | 189.9 MiB / 0.3943 s (n=10) | 560.5 MiB / 1.0365 s (n=10) | 857.3 MiB / 4.5684 s (n=10) |
| QR decoding · 205×205 · jsQR / ZXing | — | 75.4 MiB / 0.0694 s (n=10) | 69.2 MiB / 0.0486 s (n=10) |
| QR decoding · 345×345 · jsQR / ZXing | — | 77.4 MiB / 0.0835 s (n=10) | 70.3 MiB / 0.0550 s (n=10) |
| QR decoding · 685×685 · jsQR / ZXing | — | 82.2 MiB / 0.1392 s (n=10) | 83.5 MiB / 0.0912 s (n=10) |
| HEIC decoding · 64×64 · libheif | 26.9 MiB / 0.0437 s (n=10) | 84.7 MiB / 0.2071 s (n=10) | 86.0 MiB / 0.0937 s (n=10) |
| HEIC decoding · 512×384 · libheif | 30.1 MiB / 0.0645 s (n=10) | 113.8 MiB / 0.5813 s (n=10) | 100.7 MiB / 0.2345 s (n=10) |
| HEIC decoding · 1536×1024 · libheif | 54.8 MiB / 0.2076 s (n=10) | 195.2 MiB / 11.5825 s (n=10) | 134.0 MiB / 5.0322 s (n=10) |

The four database/PDF additions come from separate later cohorts, with ten complete Node trials each. [Database/PDF details](DATABASE-PDF-CURRENT.md) and [ImageMagick/qpdf details](IMAGEPDF-CURRENT.md) include Bun, larger workloads, artifacts and original failures. The first two artifact tables below list 43 package identities; the later XML/XZ/bzip2/OpenPGP table adds eight. Helpers and unused direct versions are not independently measured engines.

PGlite supplies PostgreSQL behavior, with materially higher startup cost than the SQLite task; these SQL workloads are not identical. Ghostscript rewrites PDF, qpdf linearizes its structure, and PDFium renders pages: their costs cannot establish a fastest PDF engine. The 2022 Ghostscript wrapper needs its recorded loader adaptation. ImageMagick Q8 loses 16-bit precision; its 8-bit resize cost is not equivalent to the existing Q16 HDRI command. Bun rejects the separate Memory64 build. The older qpdf 11.0.0 candidate also does not add a missing capability: the existing bounded Safe Bash command already embeds qpdf 12.4.3.

The rows compare concrete tested work, not complete API compatibility. Codec versions and encoder quality scales differ; retain output bytes and pixel-error records when selecting encoders. Lua and Python variants have different language/library coverage. SQLite rows share the query fixture; persistence/concurrency capabilities are not established by this task. Regex rows share captured values but engines differ in supported expressions.

The six medium fixtures are: resvg 1024²-pixel geometric SVG; libarchive 4 MiB ZIP extraction; tree-sitter 1000 JavaScript functions; Graphviz 100 nodes; HarfBuzz the recorded mixed-script shaping repetitions; ZXing the medium QR corpus. Exact input receipts and every result key remain under this audit directory.

Observed limits that affect decisions:

- zstd-codec Simple fails the 16 MiB text fixture in 10/10 trials; its Streaming API passes the same-size cohort. Do not generalize the Simple failure to all APIs.
- RE2 whole-string repeated scanning grows sharply on this wrapper/task. The per-line row produces the same checked captures with much less CPU; whole-expression API semantics remain distinct.
- Default MicroPython heap fails the 1M-element list in 10/10 trials; the explicitly configured 16 MiB heap succeeds.
- The original Opus fixture decodes 36168 frames where its Ogg granule and native libsndfile both require 36000. The matching waveform prefix does not qualify the extra trailing frames. All120 longer independently encoded audio trials pass. A controlled Ogg re-page diagnostic preserves every Opus packet/native PCM byte and changes the wrapper result36168→36000, isolating the page-boundary trimming limitation. See AUDIO-CURRENT.md.
- Tesseract short-phrase success is not a page-quality qualification. The matched-model page/skew/noise corpus completed 120 cold trials; see OCR-MATCHED-CURRENT.md for native-addon/WASM cost and word-error rates using identical English model bytes.
- Native addon counterparts for resvg and libvips completed80cold trials and60warm outputs; see NATIVE-ADDONS-CURRENT.md. Browser costs and concurrent execution have separate tables with explicit valid counts.

## Provisional inclusion decisions

These recommendations concern the measured tasks and remain provisional during the audit. A direct API's lower cost does not include a future Safe Bash worker, SafeFS integration or resource controls. Keep each optional capability independently loadable; the measurements do not justify expanding the default bundle.

| Need | Candidate to consider | Decision supported by measurements | Remaining boundary |
|---|---|---|---|
| SVG rasterization | resvg WASM | Worth a focused optional package when WASM portability is required. Its native counterpart has lower cost on the matched geometric corpus. [Comparison](NATIVE-ADDONS-CURRENT.md). | The separate [supplied-font SVG corpus](SVG-TEXT-CURRENT.md) extends qualification to text, clipping, gradients and masks. Broader fonts/features and general renderer parity remain unqualified. |
| PDF page rendering | PDFium | Worth a focused rendering alternative. It uses less memory and CPU than the existing MuPDF command on the matched all-page PPM task. [Same-page comparison](RENDER-PPM-CURRENT.md). | Direct API versus bounded CLI/worker; rendering does not replace MuPDF's other operations. |
| ZIP extraction only | Existing fflate first; libarchive if additional formats are required | fflate has the lowest JS-host footprint on every tested ZIP profile. A second WASM archive engine is not justified by ZIP extraction alone. [Same-archive comparison](ZIP-MATCHED-CURRENT.md). | fflate is already installed. These measurements do not qualify 7z, RAR, encryption, path safeguards or cancellation for the direct candidates. |
| TAR and 7z extraction | libarchive WASM as a focused optional API | All regular-file paths and bytes qualify against original payloads on both Node and Bun. Compare the direct API with the existing 7zip command in the [same-payload TAR/7z table](ARCHIVE-FORMATS-CURRENT.md). | Direct API costs omit a future SafeFS command integration. RAR, encryption, symlinks, hostile paths and cancellation remain unqualified. |
| Embedded Lua | Qualify Wasmoon for the required language subset and host | The original allocation workload and later [sorting, patterns and coroutines](LUA-WORK-CURRENT.md) favor Wasmoon on Node. [Host callbacks](LUA-HOST-CURRENT.md) preserve complete outputs; Bun has explicit CPU/memory tradeoffs. | Lua5.3/32-bit versus Lua5.4/64-bit integer behavior differs. This does not qualify complete Pandoc filters, host object conversion, SafeFS, cancellation or engine-memory enforcement. |
| SQL without PostgreSQL-specific requirements | Qualify one focused SQLite engine; do not select the default TypeScript engine from its language alone | The [same-SQL comparison](SQL-MATCHED-CURRENT.md) validates native SQLite, official SQLite WASM and sql.js on identical 1k/10k/100k-row work. The configured sql.js command uses less memory and CPU than the default TypeScript command on the complete Node 10k-row cohort. | The audit adapter is synchronous; cancellation, enforced engine-memory limits and persistence remain unqualified. Native versions and API boundaries differ. Keep earlier overview costs separate from this later workload. |
| PostgreSQL semantics | PGlite when PostgreSQL behavior is required | The [same-SQL comparison](SQL-MATCHED-CURRENT.md) now provides identical work across PostgreSQL, SQLite and DuckDB at three scales. PGlite startup is materially heavier than the measured SQLite routes; retain it for required behavior. | This is in-memory relational work, not dialect parity, durable storage or concurrent writers. Earlier overview SQL rows use a different workload and are not pooled. |
| Python scripting | MicroPython for a narrow language subset; Pyodide for its libraries | A configured MicroPython heap is much lighter on the list-sum task. Preserve Pyodide when the measured optional scientific/data libraries are required. [Library comparisons](PYTHON-PAIRED-CURRENT.md). | MicroPython is not a full CPython replacement; default heap failure and explicit 16 MiB heap remain separate. |
| Individual image codecs | jSquash PNG/JPEG/WebP/AVIF | Consider a focused codec when its exact format and API meet the need; retain each codec's measured output size/error and CPU. | Encoder settings differ from native references. These costs do not replace a matched libvips resize or whole image pipeline comparison. |
| Syntax trees, graph layout, font shaping or QR decoding | tree-sitter, Graphviz, HarfBuzz, ZXing | Each has validated useful work at three scales. Add only the specific capability the application needs; their unrelated task costs cannot rank them against one another. | Recorded fixtures cover JavaScript functions, generated graphs, supplied-font shaping and QR images, not each engine's full feature set. |
| PDF rewriting | Ghostscript | Consider only for a required rewriting capability. Real conversions pass, but the tested wrapper is old and needs a loader adaptation. [PDF results](DATABASE-PDF-CURRENT.md). | AGPL-3.0 wrapper declaration, transitive notices and maintenance suitability remain separate from performance. |
| PDF linearization | Existing bounded qpdf command first | The older candidate duplicates an available capability; lower direct-API cost alone is not a reason to add another version. [Matched linearization](QPDF-LINEARIZE-CURRENT.md). | Different versions and integration contracts. |
| High-precision image work | Existing Q16 HDRI command | Keep its precision when required. The cheaper Q8 candidate loses the tested 16-bit levels. [Precision and memory](MAGICK-MEMORY-CURRENT.md). | Q8 is a possible explicitly limited 8-bit alternative; Memory64 is unsupported by the tested Bun runtime. |
| LZ4 frame compression | Focused @foxglove/wasm-lz4 API or JavaScript alternative | All 300 cold trials and 600 repeated operations validate exact bytes. [LZ4 comparison](LZ4-CURRENT.md) includes Node/Bun/native hosts and compressed size. | Memory/CPU tradeoffs depend on input size and lifetime. lz4js accepts an invalid header checksum and returns truncated output for an undersized destination; WASM rejects both. Neither API is a Safe Bash integration. |
| XML parsing and XPath | Evaluate a bounded libxml2 XPath route | Complete medium Node trials show lower peak memory and CPU for the direct WASM API than the published JavaScript XPath path. [Same-input comparison](XML-XPATH-CURRENT.md). | Existing xmllint already uses libxml2 for schemas. Direct API costs omit SafeFS/worker integration; cancellation and engine-memory enforcement are unqualified. Explicit compiled-expression ownership is needed on error paths. |
| RSA/AES OpenPGP text decryption | OpenPGP.js is leaner than the measured Bouncy Castle WASM APIs | Across all three sizes on Node and Bun, it has lower peak RSS and median CPU than both measured Bouncy Castle WASM routes. [Same-message costs](PGP-CURRENT.md). | This qualifies the recorded UTF-8/MDC subset only. Java WASM improves CPU over the Java-to-JS route, but WASM itself is not a memory advantage over OpenPGP.js here. Check repeated-use costs and AEAD boundary results before choosing a runtime. |
| Compression, regex or hashing | Select one implementation for the exact API | Existing native APIs are lean in the measured Node tasks. WASM may provide portability or required semantics; Simple versus Streaming and whole-string versus line APIs change the outcome. | Preserve the documented zstd and RE2 failures above; native-reference costs do not establish browser availability. |
| OCR and audio decoding | Existing OCR plus a matched-model WASM alternative; format-specific decoders | Use the larger [matched OCR corpus](OCR-MATCHED-CURRENT.md) and [sample-checked audio corpus](AUDIO-CURRENT.md), rather than short smoke workloads, for selection. | OCR model quality and the reproduced Opus page-boundary trimming failure remain material limits. |

## Exact candidate artifacts

The following inventory lists installed package versions and exact-version registry publication dates. Dates are maintenance signals only. Wrapper manifest licenses are not substitutes for transitive engine notices. Registry metadata matches all installed integrity pins in this snapshot; see candidate-metadata-qualification.json for tarball URLs, integrity, manifest hashes and repository metadata. Some entries are helpers or unused direct versions; actual measurements must follow their runtime receipts.

| Package | Candidate version | Baseline installed versions | Version published (UTC) | Manifest license |
|---|---|---|---|---|
| sql.js | 1.17.0 | — | 2026-11-19T09:02:15.736Z | MIT |
| @journeyapps/wa-sqlite | 2.0.11 | — | 2026-12-08T09:19:12.426Z | Not declared |
| @sqlite.org/sqlite-wasm | 3.55.0-build1 | 3.50.4-build1 | 2026-12-09T11:48:22.971Z | Apache-2.0 |
| tesseract.js | 7.0.0 | — | 2025-12-15T03:37:59.222Z | Apache-2.0 |
| tesseract.js-core | 6.1.2 | — | 2025-12-15T02:47:16.915Z | Apache-2.0 |
| @jsquash/jpeg | 1.6.0 | — | 2025-05-12T15:02:43.715Z | Apache-2.0 |
| @jsquash/png | 3.1.1 | — | 2025-05-20T14:11:32.543Z | Apache-2.0 |
| @jsquash/webp | 1.5.0 | — | 2025-05-12T15:06:24.414Z | Apache-2.0 |
| @jsquash/avif | 2.1.1 | — | 2025-05-20T14:10:44.668Z | Apache-2.0 |
| @bokuweb/zstd-wasm | 0.0.28 | — | 2026-12-06T12:48:49.770Z | MIT |
| zstd-codec | 0.1.5 | — | 2024-07-27T08:06:02.529Z | MIT |
| brotli-wasm | 3.0.1 | — | 2024-06-03T16:30:57.142Z | Apache-2.0 |
| fflate | 0.8.4 | 0.8.2, 0.8.4 | 2026-12-07T05:46:00.168Z | MIT |
| @embedpdf/pdfium | 2.15.1 | — | 2026-09-16T20:54:43.511Z | MIT |
| re2-wasm | 1.0.2 | — | 2021-09-14T17:05:27.604Z | Apache-2.0 |
| vscode-oniguruma | 2.0.1 | — | 2023-09-15T13:25:34.450Z | MIT |
| hash-wasm | 4.13.0 | — | 2026-11-07T15:04:18.613Z | MIT |
| @jitl/quickjs-wasmfile-release-sync | 0.32.0 | — | 2026-02-16T04:48:50.962Z | MIT |
| wasmoon | 1.16.0 | — | 2023-12-08T16:05:57.895Z | MIT |
| fengari | 0.1.5 | 0.1.5 | 2025-12-26T12:04:26.408Z | MIT |
| quickjs-emscripten-core | 0.32.0 | 0.32.0 | 2026-02-16T04:48:40.889Z | MIT |
| pyodide | 314.0.8 | — | 2026-11-13T21:30:37.383Z | MPL-2.0 |
| @micropython/micropython-webassembly-pyscript | 1.29.0-6 | — | 2026-08-24T14:24:52.399Z | MIT |
| @wasm-audio-decoders/flac | 0.2.12 | — | 2026-11-23T00:27:32.815Z | MIT |
| @wasm-audio-decoders/ogg-vorbis | 0.1.20 | — | 2025-10-22T23:46:37.876Z | MIT |
| mpg123-decoder | 1.0.3 | — | 2025-10-20T00:26:40.865Z | MIT |
| opus-decoder | 0.7.12 | — | 2026-08-27T23:39:47.121Z | MIT |
| @noble/hashes | 2.5.1 | 2.4.0 | 2026-12-18T03:37:08.648Z | MIT |
| ogg-opus-decoder | 1.7.5 | — | 2026-08-27T23:43:25.769Z | MIT |
| @resvg/resvg-wasm | 2.6.2 | — | 2024-03-26T13:43:40.968Z | MPL-2.0 |
| libarchive.js | 2.0.2 | — | 2024-01-27T17:37:59.768Z | MIT |
| web-tree-sitter | 0.27.3 | — | 2026-12-14T00:48:14.977Z | MIT |
| tree-sitter-javascript | 0.25.0 | — | 2025-09-01T07:14:24.995Z | MIT |
| @hpcc-js/wasm-graphviz | 1.32.1 | — | 2026-12-08T13:33:59.440Z | Apache-2.0 |
| harfbuzzjs | 1.6.4 | — | 2026-10-22T19:08:05.070Z | MIT |
| zxing-wasm | 3.1.9 | — | 2026-12-11T00:54:05.616Z | MIT |

Later candidate artifact receipts (all seven have actual useful-work measurements above):

| Package | Candidate version | Version published (UTC) | Manifest license | Exact artifact receipt |
|---|---|---|---|---|
| @electric-sql/pglite | 0.6.4 | 2026-12-21T16:20:39.999Z | Apache-2.0 | [dbpdf-install-receipt.json](dbpdf-install-receipt.json) |
| @jspawn/ghostscript-wasm | 0.0.2 | 2022-08-25T15:28:33.428Z | AGPL-3.0 | [dbpdf-install-receipt.json](dbpdf-install-receipt.json) |
| @imagemagick/magick-wasm | 0.0.47 | 2026-12-09T21:17:53.657Z | Apache-2.0 | [imagepdf-install-receipt.json](imagepdf-install-receipt.json) |
| @jspawn/qpdf-wasm | 0.0.2 | 2022-07-26T16:53:33.230Z | Apache-2.0 | [imagepdf-install-receipt.json](imagepdf-install-receipt.json) |
| @jsquash/jxl | 1.3.0 | 2025-07-12T02:51:19.844Z | Apache-2.0 | [jxl-install-receipt.json](jxl-install-receipt.json) |
| @foxglove/wasm-lz4 | 1.1.1 | 2026-11-30T21:35:32.779Z | MIT | [lz4-install-receipt.json](lz4-install-receipt.json) |
| lz4js | 0.2.0 | 2016-07-15T19:22:26.930Z | ISC | [lz4-install-receipt.json](lz4-install-receipt.json) |

Different package names do not prove a missing underlying engine. PGlite and Ghostscript are additional evaluated engines. The ImageMagick and qpdf candidates are alternate implementations of already available command capabilities; their feature/precision/interface differences are documented above.

Five package names in the original 36-entry inventory already occur in the frozen baseline: official SQLite WASM, fflate, Fengari, QuickJS core and noble hashes. Direct candidate benchmarks are alternate API/version measurements, not evidence that these packages are missing. A dash in the baseline column means no installed package-name match; it does not rule out a bundled or differently named engine. Full identities and observed caller profiles are in candidate-baseline-overlap.json.

Tesseract uses its nested core 7 runtime for actual OCR; the separately installed direct core 6.1.2 entry above is not the measured engine. Optional Safe Bash Python-library workloads use frozen Pyodide 314.0.6, while the standalone language candidate uses 314.0.8. These artifacts are not interchangeable.

Sources: hash-three-summary.json, candidate-v2-cold-summary.json, media-v2-cold-summary.json, language-cold-summary.json, next-cold-summary.json, candidate-metadata-qualification.json, dbpdf-current-summary.json, ghostscript-v2-current-summary.json, imagepdf-summary.json, and their pinned driver/fixture receipts. Raw per-process records are in runs/.

The JPEG XL and LZ4 package identities appear in the second artifact table. The encoding row uses an explicit one-thread native NumPy/OpenBLAS host setting; default native host costs and repeated-use results remain in [JPEG XL details](JXL-CURRENT.md). The WASM encoder preserves every tested RGBA byte. Its decoder changes red-channel values by one level on these lossless fixtures, reproduced without instrumentation for native and WASM streams. Those failed round trips receive no successful cost. Native libjxl 0.13.0, imagecodecs and NumPy wheel identities are separate from the npm/WASM artifact; this is a tested encoding API, not complete decoder or Safe Bash integration parity.

The LZ4 row performs compression and decompression, with all artifact checks outside the measured process. Native uses CPython/ctypes; the JS and WASM columns use Node. These cold costs are separate from the earlier compression cohort, which includes in-process reference checks. The [LZ4 report](LZ4-CURRENT.md) includes six same-input profiles, both JavaScript hosts, three twenty-call processes per route/input, exact output sizes and decoder checks.

The XML row parses identical 10,000-item input and checks the same count, sum and first/last labels. Native uses libxml2 through CPython/ctypes; JavaScript uses the published xmllint command with SafeFS; WASM uses the direct libxml2 API on Node. This is not equal command integration. All three medium cells have ten complete cold trials. The separate 100,000-item published-command cohort has 90-second timeout failures and its successful-only figures remain provisional. Full Rust/Bun comparisons and the error-path disposal control are in [XML results](XML-XPATH-CURRENT.md).

The two XZ rows decode identical CRC64 streams with every original byte checked outside measurement. Native uses CPython/liblzma; direct C/WASM and default Rust/WASM use Node. These rows omit the reduced-integrity known-size mode; its results remain separately labeled in [all XZ results](XZ-CURRENT.md). Full54cold cells and54repeated processes are complete. C/WASM rejects valid SHA-256 XZ streams, and the Rust memory option does not enforce an XZ ceiling. Lower direct-API cost does not establish full format support or bounded SafeFS command integration.

The bzip2 rows compare native libbz2/CPython, known-size JavaScript seek-bzip and Foxglove libbz2 WASM on Node. All decode the same single stream into externally checked original bytes. Both JS/WASM APIs receive known output size; Python discovers it. Direct APIs omit the published command’s SafeFS and limits. Small workspace costs more CPU and does not consistently reduce process peak RSS across the full host/input corpus. The unchanged legacy wrapper fails16MiB random input after memory growth because its source view is detached; it also requests an output-sized allocation for a four-byte scalar. Concatenation, CRC, truncation and exact-size semantics differ: read [boundary qualification](BZIP2-QUALIFICATION-CURRENT.md) with [all bzip2 costs](BZIP2-CURRENT.md). Existing bzip2 support is already WASM, so these are API alternatives.

The OpenPGP rows decrypt the same RSA-2048/AES-256/MDC UTF-8 message on Node, without a bounded SafeFS command wrapper. Key and message parsing occur on every call; whole-process costs include lazy Bouncy Castle initialization. Java/TeaVM WASM-GC and .NET managed memory are not fully represented by observed linear memory. No native GnuPG cost is assigned because its external agent lifetime would invalidate a sole-process comparison. The existing compatibility gpg command uses PGPSYM1, a different format. All eight Node/Bun routes have [three-size costs and repeated-use results](PGP-CURRENT.md). [Boundary qualification](PGP-QUALIFICATION-CURRENT.md) records wrong-key, corruption and recovery checks; .NET rejects the two tested native tag20 AEAD fixtures that the other implementations decode. No arbitrary-binary, signing, full CLI or sandbox parity is inferred.

The two OpenPGP file rows add an explicitly older distribution-built standalone native Rust CLI reference: sq 0.33.0-3 / Sequoia OpenPGP 1.19.0 / Nettle 3.9. Its exact binary, source-package recipe and dynamic libraries are pinned in [the native receipt](sq-reference-install-receipt.json); it is additional to the 51 npm candidate artifact identities. This is not a native Node addon. These rows read files anew per operation and include output writing, so they are not pooled with the earlier retained-string cohort. [All file/stream costs](PGP-STREAM-CURRENT.md) include Node/Bun and three sizes. The large Node streaming RSS range is wide; its minimum is not a deployment cap. [Output-release qualification](PGP-STREAM-QUALIFICATION-CURRENT.md) shows that sq leaves 7 MiB of plaintext after rejecting a damaged 32 MiB message, matching its documented 25 MiB withholding behavior; default OpenPGP.js streaming writes zero bytes for the same failure. The native policy also rejects the two legacy AEAD-v1 fixtures. No policy or integrity setting is weakened for costs.

The two arbitrary-binary OpenPGP rows use unarmored packets and byte-buffer/byte-stream APIs on the identical random input. No consistent peak-memory advantage was observed for streaming: Node large-message RSS ranges overlap, while its median CPU rises from 0.131 s for buffers to 0.195 s for streams. Bun streams also have higher CPU and overlapping RSS. These fresh-process results differ from armored UTF-8 text and are not pooled with them. [All binary sizes and repeated-use costs](PGP-BINARY-CURRENT.md) preserve both content types, Node/Bun and the standalone native Rust boundary.

The four later Lua rows execute identical full-output programs for sorting, text patterns, coroutines and Lua-to-JavaScript host calls. Native C Lua 5.4.6 is an additional pinned distribution reference, not a native Node addon or the Rust evaluator. Fengari0.1.5 exposes Lua5.3/32-bit integers; Wasmoon1.16.0 exposes Lua5.4/64-bit integers. Tasks avoid overflow and preserve all output bytes. These later cohorts are separate from the original million-value table sum. [Standard-library tasks](LUA-WORK-CURRENT.md) and [real host callbacks](LUA-HOST-CURRENT.md) include Node/Bun, three sizes and three repeated processes. The native host-call cell is blank because an internal Lua/C callback would be a different boundary. Wasmoon improves Node costs here; Bun can trade lower CPU for higher peak memory. Direct APIs omit SafeFS and full document-tree conversion.

The CSV rows add Arquero 8.0.3 (JavaScript/BSD-3-Clause) and Pandas 3.0.2 / NumPy 2.4.6 (native and WASM, BSD-3-Clause with bundled-library notices). These exact npm/native/WASM artifacts are additional to the earlier 51-artifact inventory; [installation hashes](dataframe-install-receipt.json) and [installed-code hashes](dataframe-artifact-receipt.json) identify them. Identical CSV grouped counts/signed sums are fully checked. [All dataframe costs](DATAFRAME-CURRENT.md) include three scales, Node/Bun, repeated calls and the existing bounded DuckDB command. Direct APIs omit SafeFS and cancellation/admission integration; larger-input memory growth differs substantially. Native Rust dataframe costs and complete SQL/dataframe parity are not inferred. The separate one-BLAS-thread native control preserves defaults in the overview.

The later [Polars Rust comparison](POLARS-CURRENT.md) uses Polars 1.33.1 in native CPython and actual Rust/WASM under Pyodide, with the identical CSV corpus. Its native/official WASM artifacts are pinned in [the receipt](polars-install-receipt.json), additional to the earlier inventories. This is a Python-hosted dataframe API, not a standalone Rust executable or direct JavaScript WASM binding. These representative cells use Pyodide 314.0.8 with 314.0.6 wheels. These are two different release catalogs, not inconsistent metadata within one release. [Runtime identity evidence](dataframe-runtime-identity.json) proves that earlier descriptive host-version labels were wrong while measured bytes stayed unchanged. Matching 314.0.8 wheels have separate [Node/Bun release pairs](DATAFRAME-RELEASES-CURRENT.md) and [Chromium costs](DATAFRAME-BROWSER-RELEASE31408-CURRENT.md). Node/Bun, native one-thread controls and repeated calls remain explicit. Larger-input native peak ranges are wide. WASM costs do not imply all Rust/WASM dataframe builds have this footprint. The Arquero cells retain their earlier cohort, without pooling or claiming adjacent paired execution.

The [same-image QR comparison](QR-CURRENT.md) uses jsQR 1.4.0 (TypeScript compiled to JavaScript, Apache-2.0) and ZXing WASM 3.1.9 (C++/WASM). Only complete ten-trial Node cells enter this overview; Bun, repeated use and compatibility diagnostics remain in the linked report. Complete decoded payloads match the identical original RGBA inputs. jsQR is QR-only; ZXing supports more formats but is restricted to QR here. This direct API task does not qualify a bounded SafeFS command or arbitrary camera images. Earlier ZXing metadata-output costs remain separate. [Exact package versions, dates and hashes](qr-install-receipt.json) add jsQR to the historical inventory; jsQR 1.4.0 was published in April 2021.

The [HEIC same-pixel comparison](HEIF-CURRENT.md) adds matching libheif 1.23.7 native/Python, classic generated JavaScript (asm.js) and WASM decoding at three sizes. Only complete ten-trial cells enter this overview. Native uses its default four decoder threads. Every decoded RGBA byte, including alpha, equals the independently generated original source. Bun, the existing ImageMagick command, repeated use and disposal are recorded separately in the linked report. HEIC already works through ImageMagick; this focused API offers an alternate implementation and does not establish a missing format capability. Direct API costs omit bounded SafeFS command integration. This controlled lossless RGB corpus does not establish camera-image, HDR, metadata or multi-image coverage. [Exact artifacts and license declarations](heif-install-receipt.json).

A separate [same-SQL comparison](SQL-MATCHED-CURRENT.md) now exercises native SQLite, the published TypeScript compatibility engine, native Rust, Rust/WASM, official SQLite WASM, sql.js, DuckDB and PGlite with identical relational work at three scales. It preserves timeout observations and provisional sample counts. The configured sql.js route uses the existing engine option with an explicit result adapter; cancellation, memory enforcement and durable storage remain unqualified. The earlier SQL figures above keep their original workload boundary and are not pooled with the new cohort.

## Later candidate artifacts and qualification status

The earlier inventory contains 51 exact candidate artifacts: the 43 listed above plus these eight pinned XML/XZ/bzip2/OpenPGP alternatives. XML medium, XZ default-mode, bzip2 and OpenPGP MDC costs now qualify for the overview; failed large-command/API cells remain explicit. Repeated-use work has its own completion counts. Only completed ten-trial cells enter the representative table. Package-name absence is not an absent capability: the existing commands already use libxml2 for schema work and liblzma for XZ and libbz2 for bzip2.

| Package | Candidate version | Version published (UTC) | Manifest license | Exact artifact / work status |
|---|---|---|---|---|
| libxml2-wasm | 0.7.2 | 2026-09-07T01:02:02.232Z | MIT | [libxml-install-receipt.json](libxml-install-receipt.json) · [Current qualification and cost status](XML-XPATH-CURRENT.md) |
| xz-decompress | 0.2.3 | 2025-07-17T09:48:10.922Z | MIT | [xz-install-receipt.json](xz-install-receipt.json) · [Current qualification and cost status](XZ-CURRENT.md) |
| lzma-wasm | 1.0.7 | 2026-05-06T08:31:21.848Z | (MIT OR Apache-2.0) | [xz-install-receipt.json](xz-install-receipt.json) · [Current qualification and cost status](XZ-CURRENT.md) |
| @foxglove/wasm-bz2 | 0.3.0 | 2026-02-17T06:56:32.751Z | MIT | [bzip2-install-receipt.json](bzip2-install-receipt.json) · [Current qualification and cost status](BZIP2-CURRENT.md) |
| bzip2-wasm | 1.0.1 | 2022-11-14T00:20:48.212Z | bzip2-1.0.6 | [bzip2-install-receipt.json](bzip2-install-receipt.json) · [Current qualification and cost status](BZIP2-CURRENT.md) |
| seek-bzip | 2.0.0 | 2020-07-31T17:39:56.050Z | MIT | [bzip2-install-receipt.json](bzip2-install-receipt.json) · [Current qualification and cost status](BZIP2-CURRENT.md) |
| @renovatebot/pgp | 2.0.7 | 2026-12-09T07:28:29.310Z | Apache-2.0 | [pgp-install-receipt.json](pgp-install-receipt.json) · [Current qualification and cost status](PGP-CURRENT.md) |
| openpgp | 6.3.3 | 2026-11-20T16:36:14.310Z | LGPL-3.0+ | [pgp-install-receipt.json](pgp-install-receipt.json) · [Current qualification and cost status](PGP-CURRENT.md) |

XML direct-API error handling has an explicit-disposal control; stored-path attribution and exact scalar XPath output checks are in [XML results](XML-XPATH-CURRENT.md). XZ known-size mode performs different integrity work: several malformed footer/checksum cases return source bytes, and the documented memory option does not cap XZ. The C/WASM candidate rejects valid SHA-256 XZ checksums. See [the independent XZ boundary corpus](XZ-QUALIFICATION-CURRENT.md) before considering either direct API. No new cost is inferred from metadata, installation or import success.

Two OpenPGP artifacts are now qualified for the documented MDC text-decryption workload: OpenPGP.js 6.3.3 and @renovatebot/pgp 2.0.7. The latter provides Bouncy Castle through Java-to-JavaScript, Java/TeaVM WASM-GC and .NET WASM. They are not Rust implementations. Costs come from this audit’s exact-byte-validated processes, not metadata or upstream benchmark claims. Their [pinned source recipe](pgp-source-receipt.json) identifies Bouncy Castle Java1.87, C#2.7.0, TeaVM0.14.1 and .NET SDK10.0.405; binaries were not rebuilt. The earlier compatibility gpg symmetric task used a non-OpenPGP format, so it cannot be ranked as equivalent decryption.

## JSON parser candidates: artifact screening only

Three simdjson-related npm artifacts were inspected as possible additional WASM engines. SHA-512 checks passed for the exact downloaded tarballs, but these are C++ source or native Node addon distributions. None contains a .wasm file. No installation, parser execution or performance measurement was performed, so these candidates receive no memory/CPU cell and no speed ranking. This finding applies to these exact artifacts; it is not proof that no simdjson WASM port exists.

| Package | Version | Published UTC | Observed distribution | Measured cost |
|---|---|---|---|---|
| @nozbe/simdjson | 3.9.4 | 2024-06-14T20:51:16.930Z | C++ source distribution; no JavaScript entry declared | Unmeasured |
| simdjson | 0.9.2 | 2021-06-14T16:26:15.879Z | Native Node addon with binding.gyp | Unmeasured |
| everything-json | 1.2.1 | 2025-05-17T23:21:29.377Z | Native Node addon with binding.gyp | Unmeasured |

The everything-json 1.2.1 README explicitly describes a browser WASM version as feasible but not planned. Native-addon and upstream performance claims were not reused as benchmark evidence. [Exact tarball hashes, entry points and supporting README excerpts](json-parser-artifact-screening.json).

Supporting evidence: [candidate-baseline-overlap.json](candidate-baseline-overlap.json) · [candidate-metadata-qualification.json](candidate-metadata-qualification.json) · [candidate-v2-receipt.json](candidate-v2-receipt.json).
