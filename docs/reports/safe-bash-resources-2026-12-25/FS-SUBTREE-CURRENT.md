# Same-directory filesystem comparison

Snapshot 2026-12-25T14:55:25.704807+00:00: 450 validated cold processes, 45/45 complete cells; 0 failed qualifications.

An initial oracle mistake expected Unicode branches and zero root directories for `tree`. The declared `LC_ALL=C` locale uses ASCII branches, and the frozen implementation counts the root. Those failed harness qualifications remain recorded ([full original output checks](fs-tree-oracle-correction.json)); corrected `tree` trials have their own recipe and prefix. The earlier root-directory workloads exposed different virtual device entries. This separate comparison lists the same `/home/audit` directory with 16, 128 or 1,024 ordinary files. Every route receives the same names, bytes and arguments. Original exclusions remain in the [main comparison](DECISION-MATRIX-CURRENT.md) and [Rust qualification report](REST-BACKENDS-CURRENT.md).

Each cell gives **kernel peak RSS median [minimum–maximum] MiB / median total CPU seconds; n**. Only ten-valid-trial cells are ready for decisions. Cold means a fresh process with warm OS caches possible; input reads, SafeFS construction, engine initialization, command execution and output capture are included. Native Rust is a standalone process, without Node or a native bridge. Rust/WASM cells include their named JavaScript host. These are whole-process costs, not marginal command allocations.

| Command / files | TypeScript · Node | TypeScript · Bun | Rust · native | Rust/WASM · Node | Rust/WASM · Bun |
|---|---:|---:|---:|---:|---:|
| ls / 16 | 91.0 [90.2–92.1] / 0.1642; 10 | 62.6 [60.7–63.0] / 0.0884; 10 | 17.8 [17.6–18.0] / 0.0027; 10 | 225.5 [223.3–229.1] / 0.2938; 10 | 386.3 [377.0–388.3] / 0.4916; 10 |
| find / 16 | 93.8 [92.6–95.8] / 0.1670; 10 | 64.3 [57.8–65.2] / 0.0969; 10 | 18.5 [18.1–19.2] / 0.0028; 10 | 223.9 [223.4–233.1] / 0.2976; 10 | 386.9 [373.8–390.6] / 0.5149; 10 |
| tree / 16 | 90.3 [89.6–90.8] / 0.1510; 10 | 62.4 [61.2–62.8] / 0.0832; 10 | 17.9 [17.2–18.2] / 0.0031; 10 | 238.5 [222.8–239.4] / 0.3561; 10 | 388.0 [381.2–395.7] / 0.5934; 10 |
| ls / 128 | 93.6 [92.9–94.2] / 0.1733; 10 | 70.8 [67.6–71.7] / 0.1263; 10 | 18.3 [17.9–18.7] / 0.0037; 10 | 228.9 [228.5–230.0] / 0.2990; 10 | 394.8 [367.1–400.4] / 0.5239; 10 |
| find / 128 | 98.3 [97.7–98.9] / 0.1885; 10 | 71.6 [67.8–73.3] / 0.1284; 10 | 18.4 [18.0–19.4] / 0.0039; 10 | 246.5 [238.8–246.9] / 0.3439; 10 | 395.5 [391.4–400.3] / 0.5974; 10 |
| tree / 128 | 93.1 [92.5–93.7] / 0.1740; 10 | 73.6 [69.6–74.3] / 0.1290; 10 | 18.2 [17.7–18.8] / 0.0067; 10 | 251.2 [225.4–252.0] / 0.5215; 10 | 405.7 [397.9–459.1] / 0.9177; 10 |
| ls / 1024 | 113.3 [112.1–114.2] / 0.2544; 10 | 98.9 [92.4–101.4] / 0.2327; 10 | 19.1 [18.6–19.7] / 0.0105; 10 | 244.6 [237.0–246.4] / 0.4043; 10 | 413.3 [405.6–419.2] / 0.6208; 10 |
| find / 1024 | 110.0 [108.2–115.4] / 0.2661; 10 | 98.0 [94.9–102.9] / 0.2449; 10 | 19.6 [19.2–20.1] / 0.0132; 10 | 252.6 [238.5–253.6] / 0.5601; 10 | 415.1 [402.7–429.4] / 0.9158; 10 |
| tree / 1024 | 122.9 [119.5–123.8] / 0.2794; 10 | 105.8 [99.3–108.5] / 0.2727; 10 | 19.2 [18.8–20.1] / 0.0355; 10 | 302.1 [277.7–322.6] / 1.7074; 10 | 438.3 [429.8–460.6] / 2.4026; 10 |

`ls -1 /home/audit` and `tree /home/audit` must match every byte of the independently generated formatted result. `find /home/audit -type f -name "*.txt"` must emit the complete matching path set exactly once; enumeration order is recorded separately. This flat-file corpus does not cover hidden files, symbolic links, permissions or recursive directory traversal. The input manifest is the oracle; no route supplies another route’s expected result.

The [JSON](fs-subtree-summary.json) retains all trial keys, raw phase observations, failures, output hashes and total CPU ranges. The [CSV](fs-subtree-matrix.csv) supports spreadsheet comparison. The operation interval runs from `engine-ready` to `executed-0`, including ordinary driver scaffolding such as artifact-directory creation; it is not exclusive algorithm CPU. Phase RSS and WASM memory capacity are observations, not process peaks. Native phase CPU uses a coarse process clock and can read zero for these short operations; whole-process CPU comes from kernel `wait4`. JS routes additionally observe memory 500 ms after disposal; the native driver does not have that checkpoint, so its value is explicitly absent. Input references and module caches can remain alive after filesystem disposal. A short idle observation does not establish a long-term retention bound.

[Input manifest](fs-subtree-fixtures.json) · [Original ls/find recipe](fs-subtree-receipt.json) · [Corrected tree recipe](fs-tree-receipt.json) · [Corrected tree oracle](fs-tree-fixtures.json) · [Artifact identity](fs-subtree-artifact-identity.json) · [Independent evidence check](fs-subtree-integrity.json) · [Verifier](verify-fs-subtree.py).

Run `python3 -I verify-fs-subtree.py .` beside the delivered JSON files and compressed raw archive. It recomputes process costs, verifies original engine PID/counters and qualified output receipts. Local mode additionally checks existing runtime/source hashes and retained outputs; archive-only verification cannot rerun engines or independently establish unretained output bytes.

[The separate twenty-call reuse comparison](FS-REUSE-CURRENT.md) measures the same large corpus with persistent engine/filesystem state. Do not pool those process peaks with these cold samples.
