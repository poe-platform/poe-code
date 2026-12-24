# Safe Bash peak-memory and CPU report

Measured 24 December 2026. [Interactive matrix](report.html) · [CSV](commands.csv) · [all package startup measurements](imports.csv) · [individual measurements](measurements.json) · [versions and provenance](report-data.json).

## Decision summary

- **Keep the new engines opt-in.** LibreOffice is the largest of the seven additions: about 1.35 GiB on the small fresh-process conversion and 1.64 GiB (1,681 MiB) across 20 calls. Its 1 GiB linear memory is only part of its process cost.
- **Use the command-free shell entry when composing a small toolset.** On the same 1,000-iteration script, `safe-bash/shell` peaked at 136 MiB; the full root import peaked at 264 MiB. These are different import graphs around the same shell.
- **Small text utilities favor individual TypeScript frontends for cold memory.** The Rust-only shell pays for its combined runtime even for one small command. Rust becomes more attractive when that runtime is already loaded or for the image/document operations where its measured CPU cost is lower.
- **Compare the requested operation, not the package name.** The TypeScript Pandoc path loaded a Rust/WASM document converter. The installed Tesseract engine used a native Rust `.node` addon; its published browser export is disabled. Neither belongs under a “pure TypeScript” label.
- **Node was leaner than Bun for most of the seven WASM additions.** Pandoc was about 374 MiB on Node versus 980 MiB on Bun in the runtime comparison. Libvips used less memory on Bun but more CPU.
- **The clearest measured optimization candidate is libvips worker provisioning.** The scratch experiment reduced its pool from eight workers to two and set concurrency to one: peak RSS fell from 256 to 210 MiB, and median CPU from 0.495 to 0.424 seconds on this resize. This is an experiment, not a shipped change.
- **Do not treat tighter WASM limits as measured RSS savings.** DuckDB with a 32 MiB linear-memory ceiling failed the CSV aggregation. Skipping its eager Parquet/JSON initialization saved only about 14 MiB here; it did not make DuckDB a small runtime.

## Main comparisons

Each cell is **maximum peak RSS / median total CPU seconds**, across three fresh-process runs. These totals include startup, workers, input setup, output validation, and the memory filesystem. The operation is equivalent within a row; outputs are not asserted to have identical formatting, compression, or rendering fidelity. Different rows are different workloads.

| Library / operation | TypeScript / JS frontend | Rust → WASM shell | Upstream → WASM | Native addon |
|---|---:|---:|---:|---:|
| grep | 94 MiB / 0.177 s | 222 MiB / 0.312 s | — | — |
| sort | 93 MiB / 0.178 s | 223 MiB / 0.300 s | — | — |
| jq | 106 MiB / 0.205 s | 221 MiB / 0.328 s | 112 MiB / 0.216 s | — |
| pandoc | 339 MiB / 1.253 s | 222 MiB / 0.480 s | 380 MiB / 1.554 s | — |
| soffice | 467 MiB / 3.046 s | 221 MiB / 0.312 s | 1383 MiB / 4.099 s | — |
| typst | — | — | 293 MiB / 0.745 s | — |
| imagemagick | 421 MiB / 4.798 s | 280 MiB / 0.444 s | 289 MiB / 0.717 s | — |
| libvips | — | — | 255 MiB / 0.526 s | — |
| pdftoppm | 244 MiB / 0.983 s | 221 MiB / 0.496 s | 190 MiB / 0.920 s | — |
| mupdf | — | — | 182 MiB / 0.437 s | — |
| qpdf | 166 MiB / 0.309 s | 226 MiB / 0.314 s | 105 MiB / 0.189 s | — |
| ffmpeg | 321 MiB / 1.247 s | 221 MiB / 0.341 s | 387 MiB / 0.714 s | — |
| sox | 279 MiB / 0.977 s | 221 MiB / 0.333 s | 97 MiB / 0.172 s | — |
| sqlite3 | — | 222 MiB / 0.363 s | 103 MiB / 0.293 s | — |
| duckdb | — | — | 582 MiB / 1.758 s | — |
| 7zip | — | — | 135 MiB / 0.408 s | — |
| node | — | — | 133 MiB / 0.516 s | — |
| python | — | — | 229 MiB / 0.876 s | — |
| ruby | — | — | 406 MiB / 1.582 s | — |
| tesseract | — | — | — | 104 MiB / 0.167 s |

The **TypeScript/JS frontend** column includes helpers that the actual operation loads; observed parent-thread WASM compilation is listed in the interactive details. The **Rust** column uses one combined shell with `forceNative: true` and no TypeScript companion. The **upstream WASM** column includes CPython, Ruby, QuickJS and SQLite even though their command-package names lack `-wasm`. “—” means no measured implementation for that cell, never zero cost. The Poppler rendering measurement is repeated under `pdftoppm` for the matching comparison.

The empty command harness (Node + memory SafeFS + measurement setup) peaked at **76 MiB / 0.097 CPU seconds**. Instantiating the empty Rust shell peaked at **221 MiB / 0.274 CPU seconds**. These baselines are context, not values subtracted from the peaks: peak differences are not exact marginal allocations.

Useful workload sizes: text operations use 4,096 lines / 100 KiB; JSON filtering uses 1,000 objects; CSV aggregation uses 10,000 rows; image resizing converts 1,600×1,200 RGB pixels to half-size PNG; audio resampling uses one second of mono 16 kHz PCM; PDF rasterization uses three pages at 96 dpi; Pandoc converts 500 Markdown sections to DOCX; Soffice converts 100 RTF paragraphs to PDF. Typst compiles 100 paragraphs. Tesseract recognizes the maintained English image fixture. The PPTX inspection case uses a ten-section presentation. Exact arguments and assertions are in [workloads.json](workloads.json).

## Runtime and repeated-call measurements

This table reuses the original seven-engine driver. Compare Node and Bun **within this table**; its input setup and validation differ slightly from the later matrix. Cold cases have three trials. Each large/repeat diagnostic has one run. RSS columns are MiB.

| Engine | Node cold | Bun cold | Node 4× input | Node 5 calls | Node 20 calls | Warm CPU / call (calls 2–5) |
|---|---:|---:|---:|---:|---:|---:|
| 7zip | 132 | 145 | 188 | 137 | — | 0.130 s |
| pandoc | 374 | 980 | 407 | 397 | — | 0.508 s |
| mupdf | 179 | 251 | 196 | 200 | — | 0.140 s |
| soffice | 1358 | — | 1367 | 1638 | 1681 | 3.366 s |
| libvips | 256 | 238 | 359 | 268 | — | 0.225 s |
| typst | 288 | 346 | 304 | 381 | 387 | 0.484 s |
| duckdb | 584 | 638 | 576 | 627 | 744 | 0.997 s |

Soffice was not benchmarked on Bun because this runtime requires JSPI. These repeats reuse the command instance and filesystem; engines retain their normal worker lifecycles and caches. Outputs are removed between calls. Normal results do not force garbage collection. Twenty-call forced-GC diagnostics peaked at 1675 MiB for soffice, 323 MiB for typst, 737 MiB for duckdb. This does not establish a leak; retained memory, allocator behavior, and worker/code lifetimes need separate attribution.

## Larger inputs and warm TypeScript/Rust calls

Fourfold inputs are one diagnostic run, not three-run estimates. For images, both dimensions double, giving four times the pixels. The warm values below are median CPU for calls 2–5 in one reused instance.

| Library | TypeScript 4× RSS / CPU | Rust 4× RSS / CPU | TS warm CPU / call | Rust warm CPU / call |
|---|---:|---:|---:|---:|
| grep | 99 MiB / 0.186 s | 231 MiB / 0.322 s | — | — |
| sort | 97 MiB / 0.179 s | 230 MiB / 0.322 s | 0.023 s | 0.003 s |
| awk | 97 MiB / 0.206 s | 229 MiB / 0.358 s | — | — |
| sed | 107 MiB / 0.209 s | 242 MiB / 0.409 s | — | — |
| jq | 133 MiB / 0.294 s | 231 MiB / 0.345 s | 0.022 s | 0.006 s |
| csvkit | 305 MiB / 17.202 s | 238 MiB / 0.416 s | — | — |
| pandoc | 410 MiB / 1.956 s | — | 0.416 s | 0.033 s |
| soffice | 722 MiB / 7.459 s | 221 MiB / 0.356 s | 1.520 s | 0.010 s |
| qpdf | 170 MiB / 0.358 s | 221 MiB / 0.337 s | — | — |
| pdftoppm | 297 MiB / 2.521 s | 220 MiB / 0.896 s | — | — |
| imagemagick | 741 MiB / 22.318 s | 323 MiB / 0.762 s | 3.853 s | 0.066 s |
| ffmpeg | 310 MiB / 1.325 s | 222 MiB / 0.341 s | — | — |
| sox | — | 221 MiB / 0.371 s | — | — |

At 4× input, the TypeScript SoX path hit its default audio-work limit, and Rust Pandoc hit its document-node limit. These cells stay empty because the work did not succeed; their failure measurements remain in the evidence. The exploratory 500-section PPTX inspection did not complete within the 90-second invocation deadline. The main matrix uses the smaller ten-section fixture; the failure is retained in the measurement evidence. This is a scalability finding, not a successful low-memory result. A completely changed 4,096-line diff also took about 31 CPU seconds in exploration; the main diff workload changes one line.

## Shared runtimes and optional payloads

| Runtime | Peak RSS / CPU | Workload |
|---|---:|---|
| safe-bash-shell | 136 MiB / 0.313 s | 1,000 arithmetic shell iterations; one host output command |
| safe-bash | 264 MiB / 0.988 s | 1,000 arithmetic shell iterations; one host output command |
| safe-bash-core-durable | 103 MiB / 0.244 s | 1,000 arithmetic shell iterations; one host output command |
| safe-js | 251 MiB / 1.003 s | 10,000-element JavaScript array and reduction |
| safe-fs | 205 MiB / 0.164 s | 16 MiB write/read through memory filesystem |

The durable shell and ordinary shell have different feature sets. The SafeJS case uses its library API; the generic Safe Bash SafeJS adapter needs a host-supplied dialect and runtime. The identical JavaScript array/reduction expression is used in the QuickJS `node` case, but this does not assert equal Node API coverage.

| Optional baseline bundle | Payload-load peak RSS / CPU | Decoded source payload |
|---|---:|---:|
| safe-bash-node-libraries | 184 MiB / 0.167 s | 41.69 MiB |
| safe-bash-python-libraries | 99 MiB / 0.056 s | 13.95 MiB |
| safe-bash-ruby-libraries | 81 MiB / 0.048 s | 5.14 MiB |

All 35 individual/baseline selections are in the interactive payload table. These are **payload-loading measurements**, not guest execution: Python wheels are decoded, Ruby source files are materialized, and JavaScript source bundles are imported. Python installation, interpreter initialization, parsing, and library work can add substantial cost. Select only the libraries you need.

## Exact scope and method

- The inventory covers **230 `safe-bash*` package directories**, including **189 command packages**. The E2E suite and playground are development applications; no deployable runtime cost is assigned to them. Every other source package has an explicit entry in the coverage ledger. Other poe-code product packages are outside this Safe Bash audit.
- The published snapshot is **Safe Bash 1.0.777**, plus separately versioned candidates. **435 installed package entries** include the bundled dependency inventory and selected standalone additions. They are not 435 independent features, and this is not a sum of their memory. Versions and artifact receipts are in `report-data.json`.
- Rust was measured from a frozen local build, SHA-256 `5e9940e6b93c679a02382eb6f06f5b2ff113ef794e6be693920b58c403140dff`. It is a candidate build, not a qualified published release. Its source checkout HEAD, diff hash and generated-file hashes are recorded. Unsupported commands never fall back into TypeScript.
- Linux `wait4` provides the peak RSS and accumulated user/system CPU for each fresh process. Worker threads are part of that process. `/proc` sampling provides supporting thread observations. Peak RSS is not JavaScript heap size and not the WASM linear-memory limit.
- Main comparisons use three fresh processes with warm OS file caches, default engine worker counts and no forced GC. Reported peak RSS is the largest of the three; CPU is the median. Min/max ranges and all trials are retained. Three trials are a small sample, not a statistical guarantee.
- Hardware: Linux x86-64, AMD EPYC 9R45, 16 logical CPUs, approximately 64 GiB RAM; Node 26.15.0 and Bun 1.4.2. The shared machine’s load average ranged 6.8–32.4. Benchmark jobs were serialized, but unrelated host activity was present. Prefer CPU totals to wall-clock throughput conclusions.
- Input and output files live in the supplied memory filesystem. Their bytes and copies are included. A disk-backed deployment will have a different memory profile. Validation checks exit status, known values/content markers and file signatures; this is not a full fidelity or compatibility suite.
- Help-only remote adapters do not exercise network services. Atomic-trash and history-provider rejections are labeled. Playwright and the generic SafeJS adapter have import-only command-package results because they require host setup; SafeJS itself has a real API workload above.
- Browser performance, concurrent invocations, every option/codec, pathological input maxima, and hard RSS ceilings were not measured. A peak below a chosen threshold on this fixture is not proof that all inputs fit that threshold.

## Complete implementation matrix

The interactive version is searchable and includes package versions, input arguments, helper observations and missing-route reasons. This full table includes help-only and capability-rejection rows; read the mode column. Each successful metric is MiB / CPU seconds.

| Library | TS/JS frontend | Rust→WASM | Upstream→WASM | Native addon | Mode |
|---|---:|---:|---:|---:|---|
| 7zip | — | — | 135 MiB / 0.408 s | — | work |
| alias | 77 MiB / 0.100 s | 221 MiB / 0.283 s | — | — | work |
| apply-patch | 81 MiB / 0.142 s | 221 MiB / 0.297 s | — | — | work |
| ast-grep | 137 MiB / 0.348 s | 222 MiB / 0.341 s | — | — | work |
| audio | 203 MiB / 0.675 s | 228 MiB / 0.324 s | — | — | work |
| awk | 99 MiB / 0.213 s | 222 MiB / 0.329 s | — | — | work |
| base32 | 89 MiB / 0.169 s | 222 MiB / 0.284 s | — | — | work |
| base64 | 89 MiB / 0.154 s | 222 MiB / 0.293 s | — | — | work |
| basenc | 89 MiB / 0.158 s | 222 MiB / 0.293 s | — | — | work |
| bc | 77 MiB / 0.103 s | 221 MiB / 0.289 s | — | — | work |
| bzip2 | 113 MiB / 0.188 s | 222 MiB / 0.331 s | — | — | work |
| cal | 91 MiB / 0.159 s | 222 MiB / 0.276 s | — | — | work |
| caller | 77 MiB / 0.103 s | 221 MiB / 0.273 s | — | — | rejected |
| chmod | 85 MiB / 0.146 s | 222 MiB / 0.298 s | — | — | work |
| cmp | 84 MiB / 0.151 s | 222 MiB / 0.290 s | — | — | work |
| col | 104 MiB / 0.300 s | 222 MiB / 0.324 s | — | — | work |
| colrm | 85 MiB / 0.147 s | — | — | — | work |
| column | 100 MiB / 0.217 s | 222 MiB / 0.313 s | — | — | work |
| comm | 84 MiB / 0.149 s | 222 MiB / 0.292 s | — | — | work |
| cp | 87 MiB / 0.152 s | 223 MiB / 0.302 s | — | — | work |
| csplit | 92 MiB / 0.186 s | 226 MiB / 0.297 s | — | — | work |
| csvcut | 98 MiB / 0.237 s | 222 MiB / 0.306 s | — | — | work |
| csvgrep | 106 MiB / 0.211 s | 222 MiB / 0.310 s | — | — | work |
| csvkit | 235 MiB / 4.187 s | 222 MiB / 0.364 s | — | — | work |
| curl | 87 MiB / 0.158 s | — | — | — | help |
| date | 86 MiB / 0.166 s | 222 MiB / 0.267 s | — | — | work |
| dd | 80 MiB / 0.122 s | 222 MiB / 0.305 s | — | — | work |
| df | 82 MiB / 0.136 s | 222 MiB / 0.298 s | — | — | work |
| diff | 125 MiB / 0.246 s | 294 MiB / 0.435 s | — | — | work |
| diff3 | 88 MiB / 0.173 s | 222 MiB / 0.286 s | — | — | work |
| diffpdf | 238 MiB / 0.639 s | 222 MiB / 0.296 s | — | — | work |
| docx | 281 MiB / 1.689 s | — | — | — | work |
| dos2unix | 92 MiB / 0.170 s | 222 MiB / 0.303 s | — | — | work |
| dot | 95 MiB / 0.183 s | 222 MiB / 0.308 s | — | — | work |
| du | 88 MiB / 0.163 s | 222 MiB / 0.290 s | — | — | work |
| duckdb | — | — | 582 MiB / 1.758 s | — | work |
| egrep | 94 MiB / 0.188 s | 222 MiB / 0.307 s | — | — | work |
| enable | 77 MiB / 0.100 s | — | — | — | help |
| env | 84 MiB / 0.143 s | 222 MiB / 0.267 s | — | — | work |
| envsubst | 77 MiB / 0.110 s | 221 MiB / 0.283 s | — | — | work |
| exiftool | 140 MiB / 0.237 s | 230 MiB / 0.302 s | — | — | work |
| expand | 90 MiB / 0.157 s | 222 MiB / 0.295 s | — | — | work |
| expr | 83 MiB / 0.140 s | 221 MiB / 0.294 s | — | — | work |
| factor | 85 MiB / 0.145 s | 222 MiB / 0.293 s | — | — | work |
| fd | 83 MiB / 0.147 s | 222 MiB / 0.313 s | — | — | work |
| ffmpeg | 321 MiB / 1.247 s | 221 MiB / 0.341 s | 387 MiB / 0.714 s | — | work |
| ffprobe | 274 MiB / 0.829 s | 222 MiB / 0.296 s | — | — | work |
| fgrep | 96 MiB / 0.189 s | 222 MiB / 0.321 s | — | — | work |
| file | 85 MiB / 0.145 s | 222 MiB / 0.291 s | — | — | work |
| find | 93 MiB / 0.195 s | 222 MiB / 0.307 s | — | — | work |
| fmt | 91 MiB / 0.180 s | 222 MiB / 0.305 s | — | — | work |
| fold | 86 MiB / 0.155 s | 222 MiB / 0.294 s | — | — | work |
| fontconfig | — | — | 94 MiB / 0.155 s | — | work |
| getconf | 78 MiB / 0.109 s | 222 MiB / 0.277 s | — | — | work |
| getopt | 85 MiB / 0.147 s | 221 MiB / 0.298 s | — | — | work |
| gh | 100 MiB / 0.214 s | 221 MiB / 0.287 s | — | — | help |
| git | 102 MiB / 0.163 s | — | — | — | work |
| gpg | 90 MiB / 0.163 s | 222 MiB / 0.325 s | — | — | work |
| grep | 94 MiB / 0.177 s | 222 MiB / 0.312 s | — | — | work |
| gzip | 93 MiB / 0.184 s | 222 MiB / 0.305 s | — | — | work |
| hexdump | 91 MiB / 0.165 s | 222 MiB / 0.313 s | — | — | work |
| hostname | 78 MiB / 0.102 s | 225 MiB / 0.283 s | — | — | work |
| html-to-markdown | 283 MiB / 3.595 s | 222 MiB / 0.320 s | — | — | work |
| htmlq | 190 MiB / 1.349 s | 222 MiB / 0.332 s | — | — | work |
| iconv | 92 MiB / 0.177 s | 222 MiB / 0.309 s | — | — | work |
| id | 78 MiB / 0.109 s | 221 MiB / 0.286 s | — | — | work |
| imagemagick | 421 MiB / 4.798 s | 280 MiB / 0.444 s | 289 MiB / 0.717 s | — | work |
| install | 88 MiB / 0.166 s | 223 MiB / 0.291 s | — | — | work |
| join | 84 MiB / 0.158 s | 222 MiB / 0.297 s | — | — | work |
| jpegtran | 94 MiB / 0.208 s | — | — | — | work |
| jq | 106 MiB / 0.205 s | 221 MiB / 0.328 s | 112 MiB / 0.216 s | — | work |
| less | 82 MiB / 0.130 s | 222 MiB / 0.299 s | — | — | work |
| libvips | — | — | 255 MiB / 0.526 s | — | work |
| llm | 91 MiB / 0.192 s | — | — | — | help |
| locale | 77 MiB / 0.108 s | 221 MiB / 0.276 s | — | — | work |
| ls | 89 MiB / 0.166 s | 222 MiB / 0.300 s | — | — | work |
| mcp | 84 MiB / 0.139 s | — | — | — | help |
| mcpfs | 87 MiB / 0.155 s | — | — | — | help |
| md5sum | 91 MiB / 0.158 s | 224 MiB / 0.300 s | — | — | work |
| mdq | 117 MiB / 0.468 s | 222 MiB / 0.352 s | — | — | work |
| media | 83 MiB / 0.148 s | — | — | — | rejected |
| mktemp | 86 MiB / 0.150 s | 222 MiB / 0.291 s | — | — | work |
| mmdc | 138 MiB / 0.250 s | 222 MiB / 0.294 s | — | — | work |
| more | 82 MiB / 0.127 s | 222 MiB / 0.285 s | — | — | work |
| mupdf | — | — | 182 MiB / 0.437 s | — | work |
| neato | 96 MiB / 0.181 s | 222 MiB / 0.304 s | — | — | work |
| nl | 89 MiB / 0.177 s | 222 MiB / 0.298 s | — | — | work |
| node | — | — | 133 MiB / 0.516 s | — | work |
| nproc | 78 MiB / 0.102 s | 221 MiB / 0.285 s | — | — | work |
| numfmt | 83 MiB / 0.121 s | 221 MiB / 0.295 s | — | — | work |
| ocrmypdf | 83 MiB / 0.109 s | — | — | — | work |
| od | 91 MiB / 0.140 s | 222 MiB / 0.310 s | — | — | work |
| op | 86 MiB / 0.150 s | 221 MiB / 0.291 s | — | — | help |
| openssl | 95 MiB / 0.182 s | 222 MiB / 0.308 s | — | — | work |
| pandoc | 339 MiB / 1.253 s | 222 MiB / 0.480 s | 380 MiB / 1.554 s | — | work |
| paste | 84 MiB / 0.151 s | 222 MiB / 0.288 s | — | — | work |
| patch | 88 MiB / 0.167 s | 222 MiB / 0.295 s | — | — | work |
| pathchk | 78 MiB / 0.108 s | 223 MiB / 0.284 s | — | — | work |
| pdfimages | 153 MiB / 0.244 s | 221 MiB / 0.326 s | — | — | work |
| pdfinfo | 205 MiB / 0.410 s | 222 MiB / 0.296 s | — | — | work |
| pdfseparate | 160 MiB / 0.282 s | 221 MiB / 0.305 s | — | — | work |
| pdftk | 135 MiB / 0.316 s | 221 MiB / 0.323 s | — | — | work |
| pdftoppm | 244 MiB / 0.983 s | 221 MiB / 0.496 s | 190 MiB / 0.920 s | — | work |
| pdftotext | 221 MiB / 1.231 s | 223 MiB / 0.326 s | — | — | work |
| pdfunite | 161 MiB / 0.308 s | 222 MiB / 0.303 s | — | — | work |
| playwright-cli | — | — | — | — | import-only |
| poppler | — | — | 190 MiB / 0.920 s | — | work |
| pptx | 235 MiB / 4.667 s | — | — | — | work |
| pr | 95 MiB / 0.184 s | 222 MiB / 0.331 s | — | — | work |
| printenv | 80 MiB / 0.126 s | 222 MiB / 0.268 s | — | — | work |
| printf | 92 MiB / 0.157 s | 221 MiB / 0.288 s | — | — | work |
| python | — | — | 229 MiB / 0.876 s | — | work |
| qpdf | 166 MiB / 0.309 s | 226 MiB / 0.314 s | 105 MiB / 0.189 s | — | work |
| qrencode | 235 MiB / 0.492 s | 221 MiB / 0.301 s | — | — | work |
| readlink | 85 MiB / 0.145 s | 222 MiB / 0.293 s | — | — | work |
| realpath | 85 MiB / 0.153 s | 224 MiB / 0.292 s | — | — | work |
| rev | 92 MiB / 0.170 s | 222 MiB / 0.295 s | — | — | work |
| rg | 93 MiB / 0.175 s | 222 MiB / 0.292 s | — | — | work |
| rgrep | 94 MiB / 0.176 s | 222 MiB / 0.320 s | — | — | work |
| rsvg-convert | 269 MiB / 0.583 s | 225 MiB / 0.319 s | — | — | work |
| ruby | — | — | 406 MiB / 1.582 s | — | work |
| safejs | — | — | — | — | import-only |
| sed | 102 MiB / 0.201 s | 222 MiB / 0.363 s | — | — | work |
| seq | 88 MiB / 0.150 s | 221 MiB / 0.305 s | — | — | work |
| sha1sum | 91 MiB / 0.161 s | 223 MiB / 0.291 s | — | — | work |
| sha256sum | 91 MiB / 0.167 s | 222 MiB / 0.299 s | — | — | work |
| sha512sum | 90 MiB / 0.162 s | 227 MiB / 0.307 s | — | — | work |
| shuf | 82 MiB / 0.140 s | 221 MiB / 0.302 s | — | — | work |
| sips | 279 MiB / 4.601 s | 249 MiB / 0.437 s | — | — | work |
| sleep | 80 MiB / 0.113 s | 222 MiB / 0.276 s | — | — | work |
| soffice | 467 MiB / 3.046 s | 221 MiB / 0.312 s | 1383 MiB / 4.099 s | — | work |
| sort | 93 MiB / 0.178 s | 223 MiB / 0.300 s | — | — | work |
| sox | 279 MiB / 0.977 s | 221 MiB / 0.333 s | 97 MiB / 0.172 s | — | work |
| soxi | 81 MiB / 0.132 s | 221 MiB / 0.302 s | — | — | work |
| split | 86 MiB / 0.161 s | 222 MiB / 0.301 s | — | — | work |
| sponge | 79 MiB / 0.117 s | 221 MiB / 0.296 s | — | — | work |
| sqlite3 | — | 222 MiB / 0.363 s | 103 MiB / 0.293 s | — | work |
| ssconvert | 356 MiB / 3.215 s | 222 MiB / 0.433 s | — | — | work |
| ssh | 89 MiB / 0.137 s | — | — | — | help |
| stat | 87 MiB / 0.157 s | 222 MiB / 0.293 s | — | — | work |
| stdbuf | 78 MiB / 0.109 s | 221 MiB / 0.280 s | — | — | help |
| strings | 97 MiB / 0.189 s | 222 MiB / 0.310 s | — | — | work |
| svgo | 137 MiB / 0.774 s | 221 MiB / 0.304 s | — | — | work |
| tac | 91 MiB / 0.176 s | 222 MiB / 0.330 s | — | — | work |
| tar | 93 MiB / 0.189 s | 225 MiB / 0.309 s | — | — | work |
| tesseract | — | — | — | 104 MiB / 0.167 s | work |
| timeout | 84 MiB / 0.143 s | 222 MiB / 0.277 s | — | — | help |
| touch | 85 MiB / 0.153 s | 223 MiB / 0.308 s | — | — | work |
| trash | 78 MiB / 0.107 s | — | — | — | rejected |
| tree | 88 MiB / 0.159 s | 222 MiB / 0.316 s | — | — | work |
| truncate | 87 MiB / 0.163 s | 222 MiB / 0.291 s | — | — | work |
| tsort | 84 MiB / 0.146 s | 221 MiB / 0.272 s | — | — | work |
| typst | — | — | 293 MiB / 0.745 s | — | work |
| unalias | 77 MiB / 0.103 s | 221 MiB / 0.274 s | — | — | work |
| uname | 78 MiB / 0.106 s | 222 MiB / 0.285 s | — | — | work |
| unexpand | 88 MiB / 0.157 s | 221 MiB / 0.300 s | — | — | work |
| unix2dos | 90 MiB / 0.168 s | 222 MiB / 0.300 s | — | — | work |
| unrtf | 93 MiB / 0.170 s | 221 MiB / 0.304 s | — | — | work |
| unzip | 97 MiB / 0.191 s | 221 MiB / 0.305 s | — | — | work |
| versions | 93 MiB / 0.179 s | — | — | — | rejected |
| wdiff | 79 MiB / 0.110 s | 222 MiB / 0.297 s | — | — | work |
| wget | 87 MiB / 0.166 s | — | — | — | help |
| which | 86 MiB / 0.147 s | 222 MiB / 0.283 s | — | — | work |
| whoami | 78 MiB / 0.113 s | 221 MiB / 0.292 s | — | — | work |
| wkhtmltopdf | 353 MiB / 4.001 s | — | — | — | work |
| xan | 99 MiB / 0.212 s | 228 MiB / 0.310 s | — | — | work |
| xmllint | 130 MiB / 0.254 s | 221 MiB / 0.331 s | 100 MiB / 0.184 s | — | work |
| xq | 207 MiB / 0.940 s | 222 MiB / 0.314 s | — | — | work |
| xxd | 84 MiB / 0.123 s | 222 MiB / 0.297 s | — | — | work |
| xz | 170 MiB / 0.666 s | 222 MiB / 0.307 s | — | — | work |
| yes | 78 MiB / 0.098 s | 221 MiB / 0.278 s | — | — | help |
| yq | 88 MiB / 0.180 s | 222 MiB / 0.302 s | — | — | work |
| zcmp | 91 MiB / 0.177 s | — | — | — | work |
| zdiff | 101 MiB / 0.244 s | — | — | — | work |
| zegrep | 100 MiB / 0.210 s | — | — | — | work |
| zfgrep | 100 MiB / 0.203 s | — | — | — | work |
| zgrep | 99 MiB / 0.215 s | 221 MiB / 0.315 s | — | — | work |
| zip | 104 MiB / 0.229 s | 222 MiB / 0.329 s | — | — | work |
| zless | 92 MiB / 0.174 s | — | — | — | work |
| zmore | 92 MiB / 0.167 s | — | — | — | work |
| zstd | 97 MiB / 0.217 s | 222 MiB / 0.306 s | — | — | work |

## Source-package coverage ledger

| Package | Measured artifact version | Coverage |
|---|---|---|
| safe-bash | 1.0.777 | import measured; shared runtime cost also included in command callers |
| safe-bash-base-encoding-engine | 0.0.40 | import measured; shared runtime cost also included in command callers |
| safe-bash-byte-codec-engine | 0.0.42 | import measured; shared runtime cost also included in command callers |
| safe-bash-byte-engine | 0.0.24 | import measured; shared runtime cost also included in command callers |
| safe-bash-byte-input-engine | 0.0.37 | import measured; shared runtime cost also included in command callers |
| safe-bash-calendar-engine | 0.0.62 | import measured; shared runtime cost also included in command callers |
| safe-bash-checksum-engine | 0.0.44 | import measured; shared runtime cost also included in command callers |
| safe-bash-command-7zip-wasm | 0.0.1 | command work/help plus independent import |
| safe-bash-command-alias | 0.0.42 | command work/help plus independent import |
| safe-bash-command-apply-patch | 0.0.45 | command work/help plus independent import |
| safe-bash-command-ast-grep | 0.0.53 | command work/help plus independent import |
| safe-bash-command-audio | 0.0.36 | command work/help plus independent import |
| safe-bash-command-awk | 0.0.52 | command work/help plus independent import |
| safe-bash-command-base32 | 0.0.18 | command work/help plus independent import |
| safe-bash-command-base64 | 0.0.17 | command work/help plus independent import |
| safe-bash-command-basenc | 0.0.27 | command work/help plus independent import |
| safe-bash-command-bc | 0.0.52 | command work/help plus independent import |
| safe-bash-command-bzip2 | 0.0.33 | command work/help plus independent import |
| safe-bash-command-cal | 0.0.47 | command work/help plus independent import |
| safe-bash-command-caller | 0.0.36 | command work/help plus independent import |
| safe-bash-command-chmod | 0.0.39 | command work/help plus independent import |
| safe-bash-command-cmp | 0.0.33 | command work/help plus independent import |
| safe-bash-command-col | 0.0.35 | command work/help plus independent import |
| safe-bash-command-colrm | 0.0.31 | command work/help plus independent import |
| safe-bash-command-column | 0.0.46 | command work/help plus independent import |
| safe-bash-command-comm | 0.0.35 | command work/help plus independent import |
| safe-bash-command-cp | 0.0.38 | command work/help plus independent import |
| safe-bash-command-csplit | 0.0.43 | command work/help plus independent import |
| safe-bash-command-csvcut | 0.0.49 | command work/help plus independent import |
| safe-bash-command-csvgrep | 0.0.61 | command work/help plus independent import |
| safe-bash-command-csvkit | 0.0.67 | command work/help plus independent import |
| safe-bash-command-curl | 0.0.62 | command work/help plus independent import |
| safe-bash-command-date | 0.0.47 | command work/help plus independent import |
| safe-bash-command-dd | 0.0.38 | command work/help plus independent import |
| safe-bash-command-df | 0.0.52 | command work/help plus independent import |
| safe-bash-command-diff | 0.0.46 | command work/help plus independent import |
| safe-bash-command-diff3 | 0.0.38 | command work/help plus independent import |
| safe-bash-command-diffpdf | 0.0.43 | command work/help plus independent import |
| safe-bash-command-docx | 0.0.68 | command work/help plus independent import |
| safe-bash-command-dos2unix | 0.0.27 | command work/help plus independent import |
| safe-bash-command-dot | 0.0.45 | command work/help plus independent import |
| safe-bash-command-du | 0.0.49 | command work/help plus independent import |
| safe-bash-command-duckdb-wasm | 0.0.1 | command work/help plus independent import |
| safe-bash-command-egrep | 0.0.17 | command work/help plus independent import |
| safe-bash-command-enable | 0.0.38 | command work/help plus independent import |
| safe-bash-command-env | 0.0.37 | command work/help plus independent import |
| safe-bash-command-envsubst | 0.0.41 | command work/help plus independent import |
| safe-bash-command-exiftool | 0.0.180 | command work/help plus independent import |
| safe-bash-command-expand | 0.0.31 | command work/help plus independent import |
| safe-bash-command-expr | 0.0.32 | command work/help plus independent import |
| safe-bash-command-factor | 0.0.32 | command work/help plus independent import |
| safe-bash-command-fd | 0.0.47 | command work/help plus independent import |
| safe-bash-command-ffmpeg | 0.0.79 | command work/help plus independent import |
| safe-bash-command-ffmpeg-wasm | 0.0.100 | command work/help plus independent import |
| safe-bash-command-ffprobe | 0.0.228 | command work/help plus independent import |
| safe-bash-command-fgrep | 0.0.17 | command work/help plus independent import |
| safe-bash-command-file | 0.0.87 | command work/help plus independent import |
| safe-bash-command-find | 0.0.78 | command work/help plus independent import |
| safe-bash-command-fmt | 0.0.37 | command work/help plus independent import |
| safe-bash-command-fold | 0.0.36 | command work/help plus independent import |
| safe-bash-command-fontconfig-wasm | 0.0.1 | command work/help plus independent import |
| safe-bash-command-getconf | 0.0.49 | command work/help plus independent import |
| safe-bash-command-getopt | 0.0.40 | command work/help plus independent import |
| safe-bash-command-gh | 0.0.57 | command work/help plus independent import |
| safe-bash-command-git | 0.0.57 | command work/help plus independent import |
| safe-bash-command-gpg | 0.0.35 | command work/help plus independent import |
| safe-bash-command-grep | 0.0.48 | command work/help plus independent import |
| safe-bash-command-gzip | 0.0.38 | command work/help plus independent import |
| safe-bash-command-hexdump | 0.0.46 | command work/help plus independent import |
| safe-bash-command-hostname | 0.0.44 | command work/help plus independent import |
| safe-bash-command-html-to-markdown | 0.0.43 | command work/help plus independent import |
| safe-bash-command-htmlq | 0.0.37 | command work/help plus independent import |
| safe-bash-command-iconv | 0.0.41 | command work/help plus independent import |
| safe-bash-command-id | 0.0.45 | command work/help plus independent import |
| safe-bash-command-imagemagick | 0.0.109 | command work/help plus independent import |
| safe-bash-command-imagemagick-wasm | 0.0.38 | command work/help plus independent import |
| safe-bash-command-install | 0.0.42 | command work/help plus independent import |
| safe-bash-command-join | 0.0.38 | command work/help plus independent import |
| safe-bash-command-jpegtran | 0.0.1 | command work/help plus independent import |
| safe-bash-command-jq | 0.0.26 | command work/help plus independent import |
| safe-bash-command-jq-wasm | 0.0.8 | command work/help plus independent import |
| safe-bash-command-less | 0.0.19 | command work/help plus independent import |
| safe-bash-command-libvips-wasm | 0.0.1 | command work/help plus independent import |
| safe-bash-command-llm | 0.0.35 | command work/help plus independent import |
| safe-bash-command-locale | 0.0.41 | command work/help plus independent import |
| safe-bash-command-ls | 0.0.54 | command work/help plus independent import |
| safe-bash-command-mcp | 0.0.51 | command work/help plus independent import |
| safe-bash-command-mcpfs | 0.0.38 | command work/help plus independent import |
| safe-bash-command-md5sum | 0.0.19 | command work/help plus independent import |
| safe-bash-command-mdq | 0.0.32 | command work/help plus independent import |
| safe-bash-command-media | 0.0.30 | command work/help plus independent import |
| safe-bash-command-mktemp | 0.0.35 | command work/help plus independent import |
| safe-bash-command-mmdc | 0.0.40 | command work/help plus independent import |
| safe-bash-command-more | 0.0.18 | command work/help plus independent import |
| safe-bash-command-mupdf-wasm | 0.0.1 | command work/help plus independent import |
| safe-bash-command-neato | 0.0.31 | command work/help plus independent import |
| safe-bash-command-nl | 0.0.17 | command work/help plus independent import |
| safe-bash-command-node | 0.0.61 | command work/help plus independent import |
| safe-bash-command-nproc | 0.0.37 | command work/help plus independent import |
| safe-bash-command-numfmt | 0.0.31 | command work/help plus independent import |
| safe-bash-command-ocrmypdf | 0.0.42 | command work/help plus independent import |
| safe-bash-command-od | 0.0.29 | command work/help plus independent import |
| safe-bash-command-op | 0.0.28 | command work/help plus independent import |
| safe-bash-command-openssl | 0.0.29 | command work/help plus independent import |
| safe-bash-command-pandoc | 0.0.62 | command work/help plus independent import |
| safe-bash-command-pandoc-wasm | 0.0.1 | command work/help plus independent import |
| safe-bash-command-paste | 0.0.29 | command work/help plus independent import |
| safe-bash-command-patch | 0.0.43 | command work/help plus independent import |
| safe-bash-command-pathchk | 0.0.38 | command work/help plus independent import |
| safe-bash-command-pdfimages | 0.0.46 | command work/help plus independent import |
| safe-bash-command-pdfinfo | 0.0.30 | command work/help plus independent import |
| safe-bash-command-pdfseparate | 0.0.41 | command work/help plus independent import |
| safe-bash-command-pdftk | 0.0.79 | command work/help plus independent import |
| safe-bash-command-pdftoppm | 0.0.76 | command work/help plus independent import |
| safe-bash-command-pdftotext | 0.0.56 | command work/help plus independent import |
| safe-bash-command-pdfunite | 0.0.47 | command work/help plus independent import |
| safe-bash-command-playwright-cli | 0.0.19 | import measured; shared runtime cost also included in command callers |
| safe-bash-command-poppler-wasm | 0.0.9 | command work/help plus independent import |
| safe-bash-command-pptx | 0.0.30 | command work/help plus independent import |
| safe-bash-command-pr | 0.0.28 | command work/help plus independent import |
| safe-bash-command-printenv | 0.0.27 | command work/help plus independent import |
| safe-bash-command-printf | 0.0.28 | command work/help plus independent import |
| safe-bash-command-python | 0.0.69 | command work/help plus independent import |
| safe-bash-command-qpdf | 0.0.85 | command work/help plus independent import |
| safe-bash-command-qpdf-wasm | 0.0.6 | command work/help plus independent import |
| safe-bash-command-qrencode | 0.0.45 | command work/help plus independent import |
| safe-bash-command-readlink | 0.0.20 | command work/help plus independent import |
| safe-bash-command-realpath | 0.0.20 | command work/help plus independent import |
| safe-bash-command-rev | 0.0.26 | command work/help plus independent import |
| safe-bash-command-rg | 0.0.51 | command work/help plus independent import |
| safe-bash-command-rgrep | 0.0.17 | command work/help plus independent import |
| safe-bash-command-rsvg-convert | 0.0.41 | command work/help plus independent import |
| safe-bash-command-ruby | 0.0.30 | command work/help plus independent import |
| safe-bash-command-safejs | 0.0.29 | import measured; shared runtime cost also included in command callers |
| safe-bash-command-sed | 0.0.46 | command work/help plus independent import |
| safe-bash-command-seq | 0.0.19 | command work/help plus independent import |
| safe-bash-command-sha1sum | 0.0.17 | command work/help plus independent import |
| safe-bash-command-sha256sum | 0.0.18 | command work/help plus independent import |
| safe-bash-command-sha512sum | 0.0.17 | command work/help plus independent import |
| safe-bash-command-shuf | 0.0.25 | command work/help plus independent import |
| safe-bash-command-sips | 0.0.53 | command work/help plus independent import |
| safe-bash-command-sleep | 0.0.27 | command work/help plus independent import |
| safe-bash-command-soffice | 0.0.194 | command work/help plus independent import |
| safe-bash-command-soffice-wasm | 0.0.1 | command work/help plus independent import |
| safe-bash-command-sort | 0.0.36 | command work/help plus independent import |
| safe-bash-command-sox | 0.0.214 | command work/help plus independent import |
| safe-bash-command-sox-wasm | 0.0.21 | command work/help plus independent import |
| safe-bash-command-soxi | 0.0.42 | command work/help plus independent import |
| safe-bash-command-split | 0.0.37 | command work/help plus independent import |
| safe-bash-command-sponge | 0.0.35 | command work/help plus independent import |
| safe-bash-command-sqlite3 | 0.0.41 | command work/help plus independent import |
| safe-bash-command-ssconvert | 0.0.67 | command work/help plus independent import |
| safe-bash-command-ssh | 0.0.36 | command work/help plus independent import |
| safe-bash-command-stat | 0.0.29 | command work/help plus independent import |
| safe-bash-command-stdbuf | 0.0.28 | command work/help plus independent import |
| safe-bash-command-strings | 0.0.32 | command work/help plus independent import |
| safe-bash-command-svgo | 0.0.48 | command work/help plus independent import |
| safe-bash-command-tac | 0.0.29 | command work/help plus independent import |
| safe-bash-command-tar | 0.0.38 | command work/help plus independent import |
| safe-bash-command-tesseract | 0.0.48 | command work/help plus independent import |
| safe-bash-command-timeout | 0.0.18 | command work/help plus independent import |
| safe-bash-command-touch | 0.0.20 | command work/help plus independent import |
| safe-bash-command-trash | 0.0.31 | command work/help plus independent import |
| safe-bash-command-tree | 0.0.34 | command work/help plus independent import |
| safe-bash-command-truncate | 0.0.24 | command work/help plus independent import |
| safe-bash-command-tsort | 0.0.34 | command work/help plus independent import |
| safe-bash-command-typst-wasm | 0.0.1 | command work/help plus independent import |
| safe-bash-command-unalias | 0.0.28 | command work/help plus independent import |
| safe-bash-command-uname | 0.0.30 | command work/help plus independent import |
| safe-bash-command-unexpand | 0.0.16 | command work/help plus independent import |
| safe-bash-command-unix2dos | 0.0.30 | command work/help plus independent import |
| safe-bash-command-unrtf | 0.0.39 | command work/help plus independent import |
| safe-bash-command-unzip | 0.0.34 | command work/help plus independent import |
| safe-bash-command-versions | 0.0.7 | command work/help plus independent import |
| safe-bash-command-wdiff | 0.0.41 | command work/help plus independent import |
| safe-bash-command-wget | 0.0.34 | command work/help plus independent import |
| safe-bash-command-which | 0.0.17 | command work/help plus independent import |
| safe-bash-command-whoami | 0.0.36 | command work/help plus independent import |
| safe-bash-command-wkhtmltopdf | 0.0.53 | command work/help plus independent import |
| safe-bash-command-xan | 0.0.33 | command work/help plus independent import |
| safe-bash-command-xmllint | 0.0.32 | command work/help plus independent import |
| safe-bash-command-xmllint-wasm | 0.0.1 | command work/help plus independent import |
| safe-bash-command-xq | 0.0.17 | command work/help plus independent import |
| safe-bash-command-xxd | 0.0.44 | command work/help plus independent import |
| safe-bash-command-xz | 0.0.24 | command work/help plus independent import |
| safe-bash-command-yes | 0.0.31 | command work/help plus independent import |
| safe-bash-command-yq | 0.0.44 | command work/help plus independent import |
| safe-bash-command-zcmp | 0.0.20 | command work/help plus independent import |
| safe-bash-command-zdiff | 0.0.22 | command work/help plus independent import |
| safe-bash-command-zegrep | 0.0.18 | command work/help plus independent import |
| safe-bash-command-zfgrep | 0.0.18 | command work/help plus independent import |
| safe-bash-command-zgrep | 0.0.18 | command work/help plus independent import |
| safe-bash-command-zip | 0.0.43 | command work/help plus independent import |
| safe-bash-command-zless | 0.0.18 | command work/help plus independent import |
| safe-bash-command-zmore | 0.0.20 | command work/help plus independent import |
| safe-bash-command-zstd | 0.0.32 | command work/help plus independent import |
| safe-bash-compression-engine | 0.0.82 | import measured; shared runtime cost also included in command callers |
| safe-bash-contracts | 0.0.61 | import measured; shared runtime cost also included in command callers |
| safe-bash-core-durable | 0.0.62 | import measured; shared runtime cost also included in command callers |
| safe-bash-csv-engine | 0.0.43 | import measured; shared runtime cost also included in command callers |
| safe-bash-diff-engine | 0.0.48 | import measured; shared runtime cost also included in command callers |
| safe-bash-docx-engine | 0.0.83 | import measured; shared runtime cost also included in command callers |
| safe-bash-e2e | local / not applicable | development only; no deployed runtime to benchmark |
| safe-bash-graphviz-engine | 0.0.88 | import measured; shared runtime cost also included in command callers |
| safe-bash-io-engine | 0.0.106 | import measured; shared runtime cost also included in command callers |
| safe-bash-line-ending-engine | 0.0.54 | import measured; shared runtime cost also included in command callers |
| safe-bash-markdown-engine | 0.0.31 | import measured; shared runtime cost also included in command callers |
| safe-bash-media-engine | 0.0.43 | import measured; shared runtime cost also included in command callers |
| safe-bash-media-wasm | 0.0.17 | import measured; shared runtime cost also included in command callers |
| safe-bash-metadata-engine | 0.0.43 | import measured; shared runtime cost also included in command callers |
| safe-bash-mime-engine | 0.0.78 | import measured; shared runtime cost also included in command callers |
| safe-bash-network-engine | 0.0.55 | import measured; shared runtime cost also included in command callers |
| safe-bash-node-libraries | 0.0.38 | import measured; shared runtime cost also included in command callers |
| safe-bash-pager-engine | 0.0.53 | import measured; shared runtime cost also included in command callers |
| safe-bash-pdf-engine | 0.0.35 | import measured; shared runtime cost also included in command callers |
| safe-bash-playground | local / not applicable | development only; no deployed runtime to benchmark |
| safe-bash-pptx-engine | 0.0.35 | import measured; shared runtime cost also included in command callers |
| safe-bash-presentation-engine | 0.0.50 | import measured; shared runtime cost also included in command callers |
| safe-bash-python-libraries | 0.0.38 | import measured; shared runtime cost also included in command callers |
| safe-bash-query-engine | 0.0.49 | import measured; shared runtime cost also included in command callers |
| safe-bash-regex-engine | 0.0.78 | import measured; shared runtime cost also included in command callers |
| safe-bash-ruby-libraries | 0.0.37 | import measured; shared runtime cost also included in command callers |
| safe-bash-rust | local / not applicable | Rust-only process/workloads measured |
| safe-bash-search-engine | 0.0.45 | import measured; shared runtime cost also included in command callers |
| safe-bash-sqlite-engine | 0.0.20 | import measured; shared runtime cost also included in command callers |
| safe-bash-svg-engine | 0.0.70 | import measured; shared runtime cost also included in command callers |
| safe-bash-table-text-engine | 0.0.45 | import measured; shared runtime cost also included in command callers |
| safe-bash-text-stream-engine | 0.0.41 | import measured; shared runtime cost also included in command callers |
| safe-bash-xml-engine | 0.0.44 | import measured; shared runtime cost also included in command callers |
| safe-bash-zip-engine | 0.0.59 | import measured; shared runtime cost also included in command callers |

## Reproduction

Install the exact public Safe Bash tarball and the exact standalone artifact versions in the provenance JSON into isolated consumers. Use Node 26.15.0. Seed the in-memory filesystem with the deterministic fixtures, invoke the exported factory with the arguments in `workloads.json`, assert the recorded output conditions, then destroy the filesystem and wait for process exit. Wrap each process with Linux `wait4`; convert `ru_maxrss` KiB to bytes and add `ru_utime + ru_stime` for CPU. Run three fresh processes per successful case. Keep rejected invocations separate from work measurements. The local reproduction bundle is `out/safe-bash-resources-2026-12-24/reproduction.tar.gz` (not committed; it contains the frozen compiled Rust candidate). The retained audit archive contains the workload drivers, fixture generators, measured fixtures and supervisor; it excludes installed dependencies and caches.

No production implementation, core registration, default bundle, resource limit, or worker-pool setting was changed by this audit. The report recommends candidates for follow-up measurements; it does not claim those optimizations have shipped.
