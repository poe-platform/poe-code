# libvips operation concurrency — interim

The exact published WASM package runs the same 50% resize with upstream default concurrency, `--vips-concurrency=1`, or `--vips-concurrency=4`. This changes libvips operation scheduling. The package still creates its fixed pool of eight pthread workers. It is not a single-worker build or an adapter pool-size setting.

Cells show whole-process peak RSS min–max MiB / median CPU seconds, sampled peak process thread range, and valid cold count. Fewer than ten trials remains provisional.

| Runtime / input | Default | Concurrency 1 | Concurrency 4 |
|---|---:|---:|---:|
| node / small | 255.6–261.1 / 0.4932; 20–20 threads (n=10) | 255.4–259.0 / 0.4788; 20–20 threads (n=10) | 257.7–265.5 / 0.4955; 20–20 threads (n=10) |
| node / large | 348.0–387.8 / 0.7063; 20–20 threads (n=10) | 356.1–383.2 / 0.6922; 20–20 threads (n=10) | 366.8–413.2 / 0.7114; 20–21 threads (n=10) |
| bun / small | 220.1–235.0 / 0.6188; 48–54 threads (n=10) | 214.1–245.9 / 0.6182; 49–58 threads (n=10) | 223.6–244.5 / 0.6380; 50–60 threads (n=10) |
| bun / large | 316.2–372.7 / 0.8391; 49–59 threads (n=10) | 324.0–372.3 / 0.8350; 46–56 threads (n=10) | 312.3–361.0 / 0.8715; 52–61 threads (n=10) |

Process thread counts include host/runtime workers, whether active or idle. They do not establish how many engine threads consumed CPU at once. Startup and input preparation are included in each fresh process; output geometry and full-image error are independently validated after exit. Inputs and artifacts match the earlier leaf resize cohort; these fresh setting comparisons remain a separate cohort.

No production source or core integration changed. Selecting operation concurrency alone cannot remove workers the adapter eagerly creates. The measured ranges must determine whether it helps this particular workload; no general memory reduction is assumed. Exact hashes and invocations are in vips-threads-receipt.json and per-trial results.

Supporting evidence: [vips-threads-receipt.json](vips-threads-receipt.json).
