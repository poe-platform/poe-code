# OpenPGP telemetry controls

Three contemporaneous pairs per implementation/runtime compare the frozen 1 MiB driver with telemetry on and off. Both versions perform identical key/message parsing, decryption and file writing; every output byte is checked externally. The sole source change replaces the telemetry import with a no-op `mark`, which performs no WASM interception. Pair order is shuffled, and each pair holds the benchmark lock.

Ratios are **observer on / off**. A value above one means the observed process used more of that resource in that pair. These are kernel process measurements. Three diagnostic pairs do not constitute a ten-trial decision cell or establish that small differences are causal overhead.

| Implementation / runtime | Peak ratio min–max | Median peak ratio | CPU ratio min–max | Median CPU ratio |
|---|---:|---:|---:|---:|
| bun-js-java | 0.941–1.020 | 1.007 | 0.975–1.023 | 0.990 |
| bun-openpgpjs | 1.012–1.023 | 1.013 | 0.964–1.029 | 1.001 |
| bun-wasm-dotnet | 0.894–0.960 | 0.916 | 1.003–1.014 | 1.007 |
| bun-wasm-java | 1.001–1.028 | 1.004 | 0.911–0.979 | 0.921 |
| node-js-java | 0.997–1.016 | 1.008 | 1.015–1.020 | 1.018 |
| node-openpgpjs | 0.999–1.013 | 1.003 | 1.029–1.068 | 1.044 |
| node-wasm-dotnet | 0.988–1.001 | 0.998 | 0.977–1.032 | 1.013 |
| node-wasm-java | 0.992–0.999 | 0.996 | 1.019–1.034 | 1.020 |

These controls are not pooled with successful candidate costs. They test this instrumentation and workload, not all possible telemetry or inputs. Both versions retain the audit’s output-file and external supervisor boundary. No adjustment is subtracted from published peak/CPU values.

[All paired process values and trial keys](pgp-observer-summary.json) · [Exact on/off driver receipts](pgp-observer-receipt.json) · [External output validation records](pgp-observer-results.json) · [Candidate costs](PGP-CURRENT.md).
