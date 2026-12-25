# JPEG XL encoding and lossless-decoder qualification — interim

The focused `@jsquash/jxl` 1.3.0 WASM encoder passes independent lossless RGBA checks on Node and Bun. Its decoder does **not** preserve every original byte on this corpus. The original failed round trips remain excluded from successful-work cost comparisons; encoding alone is a separately measured task.

Cells show whole-process peak RSS range in MiB / median user + system CPU seconds. They include each host, module initialization, input handling, encoding and artifact writes. All pixel validation runs after the process exits. Encoder effort is explicitly 3 and lossless; native libjxl uses one codec thread.

| Encoding input | Native · Python/NumPy defaults | Native · one BLAS thread | WASM · Node | WASM · Bun |
|---|---:|---:|---:|---:|
| 64×64 RGBA | 30.9–31.1 / 0.6948 (n=10) | 30.9–31.1 / 0.0610 (n=10) | 73.8–77.2 / 0.0769 (n=10) | 63.9–67.5 / 0.0719 (n=10) |
| 512×384 RGBA | 45.7–46.1 / 0.9304 (n=10) | 45.8–45.9 / 0.0891 (n=10) | 115.5–122.4 / 0.2089 (n=10) | 133.4–150.2 / 0.3654 (n=10) |
| 1536×1024 RGBA | 118.1–118.3 / 1.0751 (n=10) | 118.0–118.1 / 0.2707 (n=10) | 230.7–246.4 / 0.4602 (n=10) | 239.4–272.0 / 0.6441 (n=10) |

The explicit native host control sets only `OPENBLAS_NUM_THREADS=1`. Both native configurations keep libjxl `numthreads=1` and the exact same driver/input/encoder settings. Default native processes observed 16 threads, including host-library activity; this is not evidence that the JPEG XL encoder itself used 16 threads. The default results remain visible, and the control is not pooled into them.

| Twenty encodes per process · 512×384 | Independent processes | Peak RSS range across processes · MiB | Total CPU range per process · s |
|---|---:|---:|---:|
| native / default | 3 | 47.5–47.5 | 1.2290–1.4123 |
| native / blas1 | 3 | 46.6–46.7 | 0.5919–0.5930 |
| node / default | 3 | 118.5–121.9 | 0.8027–0.8175 |
| bun / default | 3 | 148.8–156.2 | 1.0661–1.1241 |

| Lossless encoded size | Native output bytes | WASM Node output bytes | WASM Bun output bytes |
|---|---:|---:|---:|
| small | 10,853–10,853 | 10,865–10,865 | 10,865–10,865 |
| medium | 499,925–499,925 | 499,961–499,961 | 499,961–499,961 |
| large | 3,923,375–3,923,375 | 3,967,883–3,967,883 | 3,967,883–3,967,883 |

These are whole-process totals, not per-call peaks. The JS input and cached modules remain referenced during the final observation; no teardown or leak claim is made. Every encoded artifact is independently decoded and compared byte for byte.

## Decoder qualification

All six original WASM encode/decode qualifications fail the exact-RGBA criterion. The encoded streams are valid: native libjxl 0.13.0 reconstructs every original byte. The published WASM decoder changes red-channel values by one level in 13 / 849 / 7,023 pixels at the three sizes; alpha and the other channels remain exact. The same differences occur with native-encoded reference streams and on both Node and Bun. An uninstrumented run using the package’s own ImageData shim reproduces them, ruling out this audit’s observer or custom shim as the cause. This identifies an API result difference, not an upstream root cause or a claim of general format failure.

| Original lossless encode + decode | Native · Python defaults | WASM · Node | WASM · Bun |
|---|---:|---:|---:|
| small | 31.2–31.5 / 0.8514 (n=10) | Failed exact-output qualification | Failed exact-output qualification |
| medium | 45.6–46.0 / 1.1627 (n=10) | Failed exact-output qualification | Failed exact-output qualification |
| large | 118.0–118.2 / 1.4583 (n=10) | Failed exact-output qualification | Failed exact-output qualification |

The fixtures include gradients, checkers, deterministic noise, translucent pixels and fully transparent pixels. No pixel tolerance was relaxed. [Exact failure analysis](jxl-decoder-qualification.json) records channel deltas, pixel examples, independent decoding and all twelve uninstrumented cases. The native round-trip results and their three repeated processes remain separate from the encoding-only comparison.

Consider the WASM encoder as an optional focused capability when JPEG XL output is required. Do not select this decoder for byte-exact lossless RGBA recovery based on its startup footprint. Direct APIs also lack the Safe Bash worker/SafeFS budget contract. Native reference figures include CPython, NumPy and native codec builds; they are not the cost of a Node integration or proof of format-wide compatibility.

Exact artifacts: jSquash 1.3.0 (Apache-2.0 manifest), imagecodecs 2026.11.11 (BSD-3-Clause manifest, native libjxl 0.13.0), and NumPy 2.5.5. The bundled WASM engine is pinned by artifact bytes; matching the native libjxl version is not claimed. [Install receipt](jxl-install-receipt.json), [fixtures](jxl-fixtures.json), [encoding receipt](jxl-encode-run-receipt.json), [original round-trip receipt](jxl-run-receipt.json), [native host control](jxl-blas1-receipt.json), [driver derivation](jxl-encode-derivation.json), [all result keys](jxl-summary.json), and [independent summary verification](jxl-integrity.json) preserve exact boundaries.
