# OpenPGP arbitrary-binary files: buffer versus stream

This cohort removes text encoding and ASCII-armor differences: all routes read the same binary OpenPGP packet file and write the exact arbitrary binary original. Each fixture contains all 256 byte values and invalid UTF-8. Repeating byte patterns and deterministic random bytes cover three decoded sizes. Encryption is RSA-2048/AES-256/MDC with no compression; native GPG independently verifies every fixture before measurement. Ciphertext is randomized, so repeating plaintext does not create a cheaply compressible encrypted input.

Each cell is **kernel whole-process peak RSS min–max MiB / median user + system CPU seconds (valid/attempted fresh processes)**. Startup, lazy engine work and output-file writing are included. Cold means a new process, not an empty OS page cache. Qualification failures have no successful cost; fewer than ten successes remain provisional.

## Repeating binary pattern

| Route | 64 KiB | 1 MiB | 16 MiB |
|---|---:|---:|---:|
| Native Rust sq/Nettle CLI | 14.1–14.4 / 0.0052 (10/10) | 17.5–17.8 / 0.0081 (10/10) | 77.6–78.0 / 0.0536 (10/10) |
| OpenPGP.js byte buffer · Node | 70.5–71.8 / 0.0668 (10/10) | 74.5–75.6 / 0.0696 (10/10) | 135.2–135.8 / 0.1333 (10/10) |
| OpenPGP.js byte stream · Node | 72.5–73.4 / 0.0803 (10/10) | 78.3–79.2 / 0.0814 (10/10) | 130.8–137.2 / 0.1971 (10/10) |
| OpenPGP.js byte buffer · Bun | 68.1–70.2 / 0.0779 (10/10) | 70.4–73.1 / 0.0809 (10/10) | 112.2–118.5 / 0.1288 (10/10) |
| OpenPGP.js byte stream · Bun | 69.9–71.5 / 0.0853 (10/10) | 72.7–75.3 / 0.0968 (10/10) | 114.5–124.3 / 0.1802 (10/10) |

## Deterministic random bytes

| Route | 64 KiB | 1 MiB | 16 MiB |
|---|---:|---:|---:|
| Native Rust sq/Nettle CLI | 14.1–14.4 / 0.0052 (10/10) | 17.6–18.0 / 0.0080 (10/10) | 77.6–78.0 / 0.0504 (10/10) |
| OpenPGP.js byte buffer · Node | 70.7–71.9 / 0.0676 (10/10) | 74.6–75.5 / 0.0694 (10/10) | 135.0–136.0 / 0.1306 (10/10) |
| OpenPGP.js byte stream · Node | 72.4–73.3 / 0.0764 (10/10) | 78.5–79.8 / 0.0835 (10/10) | 131.3–136.4 / 0.1953 (10/10) |
| OpenPGP.js byte buffer · Bun | 67.1–70.5 / 0.0780 (10/10) | 70.7–73.0 / 0.0833 (10/10) | 116.9–119.0 / 0.1285 (10/10) |
| OpenPGP.js byte stream · Bun | 70.0–72.2 / 0.0833 (10/10) | 72.9–75.7 / 0.0980 (10/10) | 113.2–124.1 / 0.1800 (10/10) |

## Repeated 1 MiB file operations

Three independent processes per JavaScript route/content, twenty calls per process; every output checked after exit. Per-call CPU includes fresh ciphertext read, private-key/message parsing and output writing. Final RSS is observed about 250 ms after references leave scope, with no forced GC. Native sq has no measured persistent API here and gets no fabricated warm value.

| Route / content | Processes | Peak RSS MiB | Total CPU s | First operation CPU s | Later operation median CPU s | Final RSS MiB |
|---|---:|---:|---:|---:|---:|---:|
| OpenPGP.js byte buffer · Node / pattern | 3/3 | 104.3242–124.3086 | 0.1936–0.2279 | 0.0151–0.0160 | 0.0046–0.0066 | 104.3242–124.3086 |
| OpenPGP.js byte stream · Node / pattern | 3/3 | 108.9883–113.0781 | 0.2553–0.3032 | 0.0266–0.0285 | 0.0068–0.0086 | 108.9883–113.0781 |
| OpenPGP.js byte buffer · Bun / pattern | 3/3 | 90.1602–98.0312 | 0.2597–0.2972 | 0.0362–0.0406 | 0.0091–0.0097 | 72.9609–81.0977 |
| OpenPGP.js byte stream · Bun / pattern | 3/3 | 94.2148–98.6836 | 0.3417–0.3599 | 0.0525–0.0565 | 0.0119–0.0135 | 74.6328–77.1719 |
| OpenPGP.js byte buffer · Node / random | 3/3 | 103.5000–123.0156 | 0.1854–0.1927 | 0.0140–0.0159 | 0.0043–0.0051 | 103.5000–123.0156 |
| OpenPGP.js byte stream · Node / random | 3/3 | 109.1797–112.8867 | 0.2489–0.2830 | 0.0260–0.0285 | 0.0064–0.0079 | 109.1797–112.8867 |
| OpenPGP.js byte buffer · Bun / random | 3/3 | 90.5547–91.3828 | 0.2675–0.2841 | 0.0382–0.0408 | 0.0092–0.0103 | 73.5352–85.4883 |
| OpenPGP.js byte stream · Bun / random | 3/3 | 97.2812–98.9375 | 0.3382–0.3471 | 0.0521–0.0530 | 0.0116–0.0133 | 70.1133–85.9883 |

## What the comparison establishes

On the 16 MiB random-file task, Node byte buffers use 135.0–136.0 MiB / 0.1306 CPU s, versus streams at 131.3–136.4 MiB / 0.1953 CPU s. Streaming has no consistent cold peak advantage and costs about 50% more CPU here. Bun also shows overlapping peak ranges and more streaming CPU. This prevents generalizing the earlier armored-text streaming savings to all binary APIs. Repeated small-file lifetimes retain their separate observations above.

The buffer API reads a complete Uint8Array and returns a complete Uint8Array. The stream API uses 64 KiB file chunks and binary Web Streams. Both retain the library defaults `allowUnauthenticatedStream=false` and `allowUnauthenticatedMessages=false`. These are public direct APIs without a bounded SafeFS wrapper. A stream interface does not establish a memory ceiling or cancellation contract.

This cohort uses OpenPGP.js 6.3.3 and the same explicitly older native Rust sq 0.33.0-3 / Sequoia OpenPGP 1.19.0 / Nettle 3.9 distribution artifact. Native cost is a standalone process, not a native Node addon or Rust/WASM. The native process qualification found no external agent. Native GPG is an external oracle only, never a sole-process cost. No host installation changed.

Do not pool these results with [armored UTF-8 file costs](PGP-STREAM-CURRENT.md) or the earlier [managed-WASM/text-API comparison](PGP-CURRENT.md). Their representation and return types differ. A better/worse result for byte buffers can therefore refine API selection without overturning the recorded text workload. Signing, compressed messages, arbitrary algorithm support, full GnuPG behavior and sandbox integration are not qualified by this task.

The [separate output-release controls](PGP-STREAM-QUALIFICATION-CURRENT.md) use armored text and demonstrate different integrity-failure output behavior beyond the native CLI's documented 25 MiB withholding threshold. They are not malformed-binary cost measurements. Performance measurements here use only valid messages. External sampled 4 GiB/180-second cold and 600-second repeated watchdogs do not count as engine resource enforcement.

[All cells and trials](pgp-binary-summary.json) · [Original fixture hashes and native oracle](pgp-binary-fixtures.json) · [Exact executable and driver receipts](pgp-binary-run-receipt.json) · [Independent numeric checks](pgp-binary-integrity.json).
