# LZ4 frames: native, JavaScript and WASM — interim

Both `@foxglove/wasm-lz4` 1.1.1 and `lz4js` 0.2.0 pass the same valid-frame workloads on Node and Bun. The task reads frozen input, compresses it, decodes it with the same API and writes both artifacts. Every decoded byte is checked outside the measured process; every encoded frame is also decoded by system liblz4. Native-reference frames additionally pass the independent JavaScript decoder.

Cells show **whole-process kernel peak RSS range in MiB / median user + system CPU seconds**, over ten cold processes. Startup, input/output copies and file writes are included. Every route has a final 250 ms idle interval; input/module references remain live. Native includes CPython/ctypes and liblz4 1.9.4: it is not a Node native addon or a standalone C process.

| Input | Native C · CPython/ctypes | JavaScript · Node | C/WASM · Node | JavaScript · Bun | C/WASM · Bun |
|---|---:|---:|---:|---:|---:|
| text-64k.bin | 12.8–12.9 / 0.0217 | 58.5–59.6 / 0.0351 | 52.6–53.1 / 0.0267 | 34.4–34.9 / 0.0174 | 33.4–34.0 / 0.0174 |
| text-1m.bin | 16.4–16.7 / 0.0239 | 60.1–61.1 / 0.0432 | 64.6–65.7 / 0.0422 | 43.2–44.1 / 0.0469 | 48.0–50.0 / 0.0380 |
| text-16m.bin | 79.0–79.2 / 0.0661 | 96.3–97.5 / 0.1026 | 111.4–113.5 / 0.0801 | 83.4–85.2 / 0.1038 | 96.4–99.7 / 0.0783 |
| random-64k.bin | 12.8–13.0 / 0.0223 | 57.0–57.6 / 0.0306 | 52.4–53.0 / 0.0268 | 30.7–31.5 / 0.0151 | 33.4–34.1 / 0.0171 |
| random-1m.bin | 17.4–17.6 / 0.0248 | 61.2–62.0 / 0.0362 | 57.3–58.0 / 0.0309 | 41.1–41.8 / 0.0336 | 39.0–40.1 / 0.0214 |
| random-16m.bin | 92.4–92.5 / 0.0783 | 125.7–127.4 / 0.1090 | 136.9–138.1 / 0.0723 | 107.3–108.8 / 0.1027 | 125.7–127.5 / 0.0730 |

All routes use their fast/default encoder APIs; all decoders receive the expected output size. They produce different encoded sizes, so lower CPU does not mean the same compression ratio. Native and WASM frames use 64 KiB blocks; the JavaScript encoder uses 4 MiB blocks. The native/WASM output differs despite matching block flags and a published 1.9.4 source version. These observations do not isolate a language, instruction-set or compiler effect.

| Input | Native frame bytes | JavaScript frame bytes · Node / Bun | WASM frame bytes · Node / Bun |
|---|---:|---:|---:|
| text-64k.bin | 13,609 | 13,588 / 13,588 | 13,609 / 13,609 |
| text-1m.bin | 179,166 | 206,610 / 206,610 | 213,254 / 213,254 |
| text-16m.bin | 2,835,833 | 3,262,461 / 3,262,461 | 3,369,844 / 3,369,844 |
| random-64k.bin | 65,551 | 65,551 / 65,551 | 65,551 / 65,551 |
| random-1m.bin | 1,048,651 | 1,048,591 / 1,048,591 | 1,048,651 / 1,048,651 |
| random-16m.bin | 16,778,251 | 16,777,243 / 16,777,243 | 16,778,251 / 16,778,251 |

## Twenty round trips in one process

Three independent processes per route and input. Each process performs twenty complete operations and saves twenty encoded/decoded artifact pairs. These are thirty process peaks, not six hundred independent cold trials. No worker, SafeFS bridge, cancellation or budget contract is included.

| 1 MiB input / route | Processes | Peak RSS range · MiB | Total process CPU range · seconds |
|---|---:|---:|---:|
| text-1m.bin / Native C · CPython/ctypes | 3 | 16.7–16.8 | 0.0495–0.0521 |
| text-1m.bin / JavaScript · Node | 3 | 78.4–82.3 | 0.1167–0.1191 |
| text-1m.bin / C/WASM · Node | 3 | 78.8–80.3 | 0.0727–0.0810 |
| text-1m.bin / JavaScript · Bun | 3 | 54.0–54.9 | 0.1049–0.1109 |
| text-1m.bin / C/WASM · Bun | 3 | 66.3–68.2 | 0.0738–0.0766 |
| random-1m.bin / Native C · CPython/ctypes | 3 | 18.4–18.5 | 0.0441–0.0448 |
| random-1m.bin / JavaScript · Node | 3 | 95.7–101.7 | 0.0923–0.0983 |
| random-1m.bin / C/WASM · Node | 3 | 84.4–84.7 | 0.0616–0.0695 |
| random-1m.bin / JavaScript · Bun | 3 | 59.9–62.7 | 0.0857–0.0882 |
| random-1m.bin / C/WASM · Bun | 3 | 74.5–75.5 | 0.0585–0.0600 |

## Decoder behavior and inclusion boundary

The JavaScript decoder accepts a frame whose **header checksum** is invalid. Supplying an undersized destination also returns truncated bytes without throwing. The WASM decoder rejects both inputs and successfully decodes the next valid frame. Both behaviors reproduce on Node and Bun. The native wrapper rejects the invalid checksum and incomplete output too. These focused checks are separate from valid-frame cost cells; they are not a broad malformed-input or security qualification. [Exact behavior](lz4-boundary-qualification.json) preserves every result.

Consider the WASM API as a focused optional LZ4 capability when standard frame compression is required. Use the size and workload tables to choose between the tested APIs; do not treat a low cold footprint as proof of complete codec semantics. The decompressor requires a caller-supplied output length. LZ4 is a different format from gzip, XZ or Zstd and cannot transparently replace those protocols. No Safe Bash command was added.

Exact npm artifacts are pinned in [the install receipt](lz4-install-receipt.json). The WASM wrapper version was published 2026-11-30; the JavaScript version 2016-07-15. Publication dates are maintenance signals, not guarantees. The manifests declare MIT and ISC respectively; the shipped WASM wrapper also contains Apache-2.0 source headers, so the manifest alone does not describe every notice. [Published source at its registry Git revision](lz4-source-receipt.json) vendors liblz4 1.9.4 and declares Emscripten 3.1.26 with an initial 2 MiB memory. The tarball WASM bytes are hashed; this audit did not rebuild them or equate the 2 MiB declaration with physical RSS.

[Frozen inputs and native version](lz4-fixtures.json) · [Exact driver/cohort receipt](lz4-run-receipt.json) · [All costs and trial keys](lz4-summary.json) · [Independent recomputation](lz4-integrity.json). [Baseline package-name check](lz4-baseline-overlap.json) finds neither candidate name in the frozen dependency inventory; this does not exclude LZ4 bundled inside another engine. The native executable mapping in the decoder-boundary receipt comes from the actual native driver; the earlier fixture-preparation mapping also contains preparation-only libraries.
