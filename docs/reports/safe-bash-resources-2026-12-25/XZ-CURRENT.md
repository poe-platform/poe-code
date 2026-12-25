# Same XZ bytes across decoder implementations — interim

Each route decodes identical XZ preset-6 / CRC64 archives. Every output byte is compared with its original after the measured process exits. Inputs are repetitive text-like bytes or deterministic pseudorandom bytes at 64 KiB, 1 MiB and 16 MiB. This measures decoding and collecting/writing the output; archive creation and external output checking are outside the measured process.

Known-size Rust mode does **different integrity work**: it returns source bytes without rejecting several corrupted or incomplete checksums/footers. Its cells are explicitly labeled reduced checks. They are not equivalent to a complete integrity-checked decode, even when valid input produces the same expected bytes. The C candidate rejects valid SHA-256 XZ checksums, although CRC64 workloads here pass. [All boundary observations](XZ-QUALIFICATION-CURRENT.md) are part of the selection decision.

Cells show **kernel whole-process peak RSS range in MiB / median user + system CPU seconds (successful cold processes / attempts)**. Ten trials are planned per qualified cell; unfinished cells are provisional, and missing data is not zero. Cold means a fresh process, not a cleared OS cache. No import/help or malformed-input diagnostic appears as a successful cost.

## Repetitive bytes

| Implementation / host | 64 KiB decoded | 1 MiB decoded | 16 MiB decoded |
|---|---:|---:|---:|
| Native liblzma · CPython | 14.1–14.3 / 0.0288 (10/10) | 16.9–17.2 / 0.0313 (10/10) | 53.9–54.2 / 0.0504 (10/10) |
| Published xz · liblzma WASM + SafeFS · node | 84.3–88.1 / 0.1584 (10/10) | 99.8–102.4 / 0.1895 (10/10) | 154.2–177.4 / 0.3263 (10/10) |
| XZ Embedded · C/WASM stream · node | 55.9–57.2 / 0.0317 (10/10) | 63.3–64.1 / 0.0405 (10/10) | 100.8–102.2 / 0.0952 (10/10) |
| lzma-rust2 · Rust/WASM default · node | 71.8–73.0 / 0.0515 (10/10) | 82.7–84.1 / 0.0631 (10/10) | 157.8–159.9 / 0.1209 (10/10) |
| lzma-rust2 · Rust/WASM known size · reduced checks · node | 72.0–73.0 / 0.0515 (10/10) | 79.3–81.1 / 0.0613 (10/10) | 109.6–111.4 / 0.1103 (10/10) |
| Published xz · liblzma WASM + SafeFS · bun | 58.9–61.2 / 0.0952 (10/10) | 86.3–89.1 / 0.1433 (10/10) | 151.9–164.3 / 0.3643 (10/10) |
| XZ Embedded · C/WASM stream · bun | 37.5–41.8 / 0.0218 (10/10) | 44.1–44.9 / 0.0264 (10/10) | 82.6–83.7 / 0.0871 (10/10) |
| lzma-rust2 · Rust/WASM default · bun | 44.2–45.0 / 0.0241 (10/10) | 51.9–53.4 / 0.0315 (10/10) | 130.5–132.8 / 0.1006 (10/10) |
| lzma-rust2 · Rust/WASM known size · reduced checks · bun | 43.5–44.4 / 0.0228 (10/10) | 49.1–50.4 / 0.0298 (10/10) | 83.2–84.9 / 0.0876 (10/10) |

## Pseudorandom bytes

| Implementation / host | 64 KiB decoded | 1 MiB decoded | 16 MiB decoded |
|---|---:|---:|---:|
| Native liblzma · CPython | 14.1–14.3 / 0.0289 (10/10) | 17.8–18.2 / 0.0307 (10/10) | 69.9–70.1 / 0.0499 (10/10) |
| Published xz · liblzma WASM + SafeFS · node | 85.2–87.5 / 0.1593 (10/10) | 90.1–93.1 / 0.1661 (10/10) | 197.1–204.6 / 0.3077 (10/10) |
| XZ Embedded · C/WASM stream · node | 56.0–57.1 / 0.0320 (10/10) | 63.8–65.4 / 0.0382 (10/10) | 115.4–117.2 / 0.0979 (10/10) |
| lzma-rust2 · Rust/WASM default · node | 72.7–73.5 / 0.0520 (10/10) | 82.2–84.0 / 0.0570 (10/10) | 190.4–192.1 / 0.1318 (10/10) |
| lzma-rust2 · Rust/WASM known size · reduced checks · node | 72.1–73.4 / 0.0512 (10/10) | 79.9–81.6 / 0.0548 (10/10) | 141.2–143.0 / 0.1163 (10/10) |
| Published xz · liblzma WASM + SafeFS · bun | 54.8–59.1 / 0.0933 (10/10) | 66.0–70.8 / 0.1064 (10/10) | 196.8–218.1 / 0.2055 (10/10) |
| XZ Embedded · C/WASM stream · bun | 41.3–42.5 / 0.0214 (10/10) | 45.4–45.9 / 0.0256 (10/10) | 98.0–98.4 / 0.0881 (10/10) |
| lzma-rust2 · Rust/WASM default · bun | 44.2–45.2 / 0.0248 (10/10) | 54.2–54.8 / 0.0300 (10/10) | 158.4–159.5 / 0.0977 (10/10) |
| lzma-rust2 · Rust/WASM known size · reduced checks · bun | 44.1–44.8 / 0.0225 (10/10) | 51.2–52.2 / 0.0288 (10/10) | 110.7–111.3 / 0.0828 (10/10) |

Native liblzma is hosted by CPython, including interpreter startup; it is not a standalone C executable or native Node binding. The published command includes SafeFS input storage and bounded command integration. Direct C/Rust WASM calls omit future worker/SafeFS integration. Existing Safe Bash XZ already uses full liblzma WASM, so the alternative package names do not establish an absent underlying capability.

C/WASM uses lazy initialization: WASM compiles during its first stream, while the Rust API explicitly initializes before the first operation marker. Whole-process cold cost includes both paths. First-operation CPU alone cannot isolate decoder performance across these different setup boundaries. The default and known-size Rust APIs reuse the same pinned artifact; known size is independently provided from fixture metadata, and is not a claim of zero physical allocation.

The explicit audit process deadline is 180 seconds for cold runs and 600 seconds for repeated runs, with a sampled 4 GiB RSS stop. The published command also receives a 90-second signal. These settings do not prove hard memory enforcement by the direct engines; in particular, the Rust candidate still decodes valid XZ with its documented memLimit set to one byte. Failure outcomes remain in per-run records.

## Repeated use

Each medium-input entry below represents up to three independent processes, each performing twenty calls. Every call output is checked. Peak RSS covers the entire twenty-call process, not twenty independent peak samples. Later-call CPU excludes initialization and output-file writing. Final RSS is sampled about 250 ms after cleanup with module/input references retained; it is not a GC or leak claim. The observed main-thread WASM column reports visible linear-memory capacity, separate from RSS; no zero is inferred for unobserved worker memories.

| Implementation / host / input | Processes | Process peak range MiB | Total CPU range s | First-call CPU range s | Later-call median CPU range s | Final RSS range MiB | Observed main WASM range MiB |
|---|---:|---:|---:|---:|---:|---:|---:|
| Native liblzma · CPython / text | 3/3 | 16.8984–17.0859 | 0.0458–0.0633 | 0.0014–0.0032 | 0.0006–0.0007 | 17.1836–17.1953 | Not applicable |
| Native liblzma · CPython / random | 3/3 | 17.8984–18.1211 | 0.0362–0.0376 | 0.0010–0.0011 | 0.0002–0.0002 | 18.1875–18.2734 | Not applicable |
| Published xz · liblzma WASM + SafeFS · node / text | 3/3 | 162.0625–171.1641 | 0.3588–0.3785 | 0.0689–0.0739 | 0.0052–0.0075 | 158.3398–171.1641 | 101.7500–185.0000 |
| Published xz · liblzma WASM + SafeFS · node / random | 3/3 | 154.3672–166.9062 | 0.3493–0.4778 | 0.0328–0.0556 | 0.0057–0.0066 | 141.3750–166.9062 | 120.2500–185.0000 |
| XZ Embedded · C/WASM stream · node / text | 3/3 | 86.4062–88.3320 | 0.1092–0.1143 | 0.0118–0.0127 | 0.0033–0.0034 | 79.9102–81.9180 | 8.5000–8.5000 |
| XZ Embedded · C/WASM stream · node / random | 3/3 | 86.2148–88.2812 | 0.1036–0.1102 | 0.0092–0.0103 | 0.0031–0.0033 | 85.9648–88.1562 | 8.5000–8.5000 |
| lzma-rust2 · Rust/WASM default · node / text | 3/3 | 102.8867–103.6875 | 0.1203–0.1221 | 0.0105–0.0112 | 0.0026–0.0026 | 102.8867–103.6875 | 13.3125–13.3125 |
| lzma-rust2 · Rust/WASM default · node / random | 3/3 | 103.8789–106.3789 | 0.1224–0.1230 | 0.0075–0.0081 | 0.0025–0.0026 | 103.7188–106.3789 | 14.3125–14.3125 |
| lzma-rust2 · Rust/WASM known size · reduced checks · node / text | 3/3 | 98.9297–100.8281 | 0.1237–0.1291 | 0.0100–0.0123 | 0.0027–0.0028 | 98.9297–100.8281 | 10.2500–10.2500 |
| lzma-rust2 · Rust/WASM known size · reduced checks · node / random | 3/3 | 102.0273–102.9805 | 0.1236–0.1335 | 0.0070–0.0079 | 0.0027–0.0028 | 102.0273–102.9805 | 11.2500–11.2500 |
| Published xz · liblzma WASM + SafeFS · bun / text | 3/3 | 143.1328–156.9922 | 0.5592–0.6292 | 0.0490–0.0539 | 0.0183–0.0203 | 117.5000–121.3555 | 185.0000–185.0000 |
| Published xz · liblzma WASM + SafeFS · bun / random | 3/3 | 110.6758–128.3086 | 0.3425–0.3732 | 0.0355–0.0401 | 0.0103–0.0106 | 93.3711–120.1914 | 92.5000–185.0000 |
| XZ Embedded · C/WASM stream · bun / text | 3/3 | 77.8633–79.7266 | 0.1037–0.1122 | 0.0131–0.0136 | 0.0034–0.0036 | 77.4727–79.3555 | 8.5000–8.5000 |
| XZ Embedded · C/WASM stream · bun / random | 3/3 | 78.0039–78.3047 | 0.0970–0.1092 | 0.0113–0.0118 | 0.0032–0.0033 | 77.3203–77.5859 | 8.5000–8.5000 |
| lzma-rust2 · Rust/WASM default · bun / text | 3/3 | 73.9453–74.1289 | 0.1009–0.1033 | 0.0125–0.0146 | 0.0027–0.0029 | 73.8945–74.1289 | 13.3125–13.3125 |
| lzma-rust2 · Rust/WASM default · bun / random | 3/3 | 75.7344–77.1953 | 0.0940–0.0953 | 0.0110–0.0124 | 0.0027–0.0028 | 74.8867–75.9062 | 14.3125–14.3125 |
| lzma-rust2 · Rust/WASM known size · reduced checks · bun / text | 3/3 | 70.1797–70.6133 | 0.1059–0.1100 | 0.0100–0.0117 | 0.0030–0.0031 | 70.1797–70.6133 | 10.2500–10.2500 |
| lzma-rust2 · Rust/WASM known size · reduced checks · bun / random | 3/3 | 63.5156–64.6328 | 0.0920–0.0949 | 0.0098–0.0113 | 0.0028–0.0029 | 53.4531–57.6445 | 11.2500–11.2500 |

The native high-level Python API has a separately reproduced concatenated-padding boundary, while native xz CLI returns both streams. These performance fixtures each contain one stream, where complete output validation passes. Neither API can inherit the other’s compatibility from its shared liblzma library.

[Frozen fixture and native library hashes](xz-fixtures.json) · [Exact npm packages](xz-install-receipt.json) · [Tagged source and submodule pins](xz-source-receipts.json) · [Existing codec provenance](xz-baseline-overlap.json) · [Frozen driver and runtime receipt](xz-run-receipt.json) · [Behavioral qualification](XZ-QUALIFICATION-CURRENT.md) · [All trial keys](xz-summary.json) · [Independent numeric verification](xz-integrity.json).

The initial report is preserved. This audit remains active through 25 December 2026, 16:36:17 UTC.
