# SHA-256: native API, JavaScript and WASM — interim

180/180 successful cold trials of 180 planned; 18/18 cells have ten successes. Repeated workload: 18/18 successful processes of 18 planned, twenty digests each.

All routes hash the same deterministic binary inputs. Native uses the host `node:crypto` API; JavaScript uses `@noble/hashes` 2.5.1; WASM uses `hash-wasm` 4.13.0. Both packages were already installed at exact pinned artifacts. Node 26.15.0 and Bun 1.4.2 are separate hosts. This compares direct library APIs, with no SafeFS or command worker.

Cold cells: kernel process peak RSS range MiB / median total CPU seconds, with successful/attempted count. Fewer than ten successes is provisional. Qualification and known-vector startup readings are excluded. Every recorded digest must match Python hashlib outside the measured process; empty and abc known vectors qualify each engine/runtime before full-sized work.

| Input | Native API · Node | JavaScript · Node | WASM · Node | Native API · Bun | JavaScript · Bun | WASM · Bun |
|---|---:|---:|---:|---:|---:|---:|
| 64k | 53.4–53.9 / 0.0260 (10/10; target 10) | 61.6–63.2 / 0.0375 (10/10; target 10) | 62.5–65.3 / 0.0364 (10/10; target 10) | 25.6–26.0 / 0.0124 (10/10; target 10) | 34.7–35.7 / 0.0202 (10/10; target 10) | 34.3–37.5 / 0.0182 (10/10; target 10) |
| 1m | 54.2–55.0 / 0.0280 (10/10; target 10) | 62.9–63.9 / 0.0438 (10/10; target 10) | 63.5–64.1 / 0.0408 (10/10; target 10) | 26.6–28.0 / 0.0139 (10/10; target 10) | 39.4–40.8 / 0.0299 (10/10; target 10) | 42.5–43.7 / 0.0319 (10/10; target 10) |
| 16m | 69.2–70.1 / 0.0487 (10/10; target 10) | 77.8–79.0 / 0.1067 (10/10; target 10) | 79.7–82.6 / 0.0930 (10/10; target 10) | 42.3–42.8 / 0.0364 (10/10; target 10) | 55.2–56.0 / 0.0882 (10/10; target 10) | 58.5–62.0 / 0.0950 (10/10; target 10) |

This intentionally preserves the earlier hash benchmark boundary: it first calculates a native reference digest in the measured process, then loads the candidate and computes/validates the requested digest. Thus the native route also hashes the input twice. Total CPU includes reference work and startup; it is not isolated algorithm throughput. The same driver is used for all new cells, with only runtime/engine/input varying. Older media-v2 measurements remain separate.

## Repeated 16 MiB hashing

Each row targets three separate twenty-call processes. Ranges span those processes. Final RSS is a point after the last 250 ms settling interval, with input and API references retained; it is not memory after session disposal. Later CPU spans the within-process medians for hashes 2–20 and excludes initial import/reference hashing.

| Runtime / engine | Successful / attempted / planned processes | Peak RSS MiB | Final point RSS MiB | Later hash CPU s |
|---|---:|---:|---:|---:|
| node / native-sha256 | 3 / 3 / 3 | 70.1–70.3 | 70.1–70.3 | 0.0078–0.0079 |
| node / noble-sha256 | 3 / 3 / 3 | 78.3–79.4 | 78.3–79.3 | 0.0505–0.0506 |
| node / hash-wasm | 3 / 3 / 3 | 81.0–81.6 | 81.0–81.5 | 0.0364–0.0365 |
| bun / native-sha256 | 3 / 3 / 3 | 44.0–44.3 | 44.0–44.3 | 0.0077–0.0078 |
| bun / noble-sha256 | 3 / 3 / 3 | 56.4–56.9 | 56.1–56.8 | 0.0450–0.0456 |
| bun / hash-wasm | 3 / 3 / 3 | 59.9–60.0 | 59.8–60.0 | 0.0480–0.0486 |

Artifact URLs, integrity, actual JS/WASM file hashes, runtime binaries, fixture digests and source pins: [receipt](hash-three-receipt.json). All successful/failed keys and exact values: [results](hash-three-summary.json). A digest workload does not establish replacement compatibility with a bounded Safe Bash command or guarantee memory/CPU bounds for arbitrary hashing APIs.
