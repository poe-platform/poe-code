# HEIC observation controls

The primary large lossless workload showed a substantial Node/Bun CPU difference. These adjacent randomized on/off controls use the same focused WASM decoder, 1536×1024 compressed input, complete decoded output and command arguments. Only the observation-module import changes. With observation off, WebAssembly proxies, phase logs and telemetry are absent; ordinary mark-argument expressions still execute. Kernel peak RSS and process CPU are collected externally in both modes.

Every successful output equals every original/native reference RGBA byte. These forty cold processes are diagnostic controls, separate from the primary ten-trial decision cells. The comparison is not an isolated allocation attribution or a universal overhead correction.

| Host / observation | Successes / attempts | Kernel peak RSS span · MiB | Median total CPU · s | CPU span · s |
|---|---:|---:|---:|---:|
| node / on | 10/10 | 126.6–133.9 | 5.0319 | 5.0129–5.1149 |
| node / off | 10/10 | 120.9–133.6 | 5.0194 | 5.0120–5.0392 |
| bun / on | 10/10 | 132.6–142.8 | 0.5715 | 0.5676–0.6364 |
| bun / off | 10/10 | 131.9–159.6 | 0.5723 | 0.5600–0.6061 |

| Host | Complete adjacent pairs | Median on/off peak ratio | Median on/off CPU ratio |
|---|---:|---:|---:|
| node | 10 | 1.0119 | 1.0027 |
| bun | 10 | 1.0054 | 0.9988 |

Without the observation module, median total CPU remains 5.0194 seconds on Node and 0.5723 seconds on Bun for the exact same decoded result. These observed costs include host startup and decoding; they do not identify a compiler, JIT or codec function as the cause. No primary measurement has been adjusted by subtraction.

[All observations, pairs and failures](heif-observer-summary.json) · [Frozen driver and exact artifacts](heif-observer-receipt.json) · [Independent counter and output-receipt check](heif-observer-integrity.json) · [Primary HEIC costs](HEIF-CURRENT.md).
