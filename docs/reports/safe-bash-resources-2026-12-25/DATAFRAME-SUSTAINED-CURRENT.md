# Dataframe APIs: 100 calls in one process

Each process reads and groups the same 100,000-row / 2.1 MiB CSV 100 times. Every returned group/count/sum is independently validated after exit. This uses the unchanged drivers and exact artifacts from [the cold/20-call comparison](DATAFRAME-CURRENT.md). Three independent processes per route, default garbage collection, no forced collection or added intra-loop idle. The one-thread native option remains explicit. These are process samples; calls are not independent peak-memory samples.

| Implementation | Processes | Kernel peak RSS MiB | Total process CPU s | Later median operation CPU s | Last 20 median operation CPU s | Final RSS MiB |
|---|---:|---:|---:|---:|---:|---:|
| native-pandas | 3/3 | 96.2539–97.0625 | 3.5605–3.7096 | 0.0164–0.0173 | 0.0165–0.0174 | 85.9609–86.1836 |
| native-pandas-one-blas-thread | 3/3 | 96.5039–96.6641 | 2.5229–2.7101 | 0.0156–0.0170 | 0.0151–0.0170 | 85.7695–86.0391 |
| node-pandas | 3/3 | 418.9023–440.6484 | 8.1487–8.6276 | 0.0277–0.0289 | 0.0265–0.0285 | 418.9023–439.7422 |
| bun-pandas | 3/3 | 429.9258–451.8555 | 7.5806–8.9443 | 0.0251–0.0278 | 0.0245–0.0263 | 414.6953–424.4219 |
| node-arquero | 3/3 | 463.4883–487.0000 | 8.2202–8.9672 | 0.0770–0.0817 | 0.0749–0.0794 | 431.9336–445.9102 |
| bun-arquero | 3/3 | 224.0586–248.1758 | 5.9288–6.6117 | 0.0548–0.0612 | 0.0625–0.0651 | 131.4219–216.0312 |

## RSS during continued use

RSS below is sampled at the artifact-written marker after the indicated call. It can fall during garbage collection and is not the process high-water mark. The range spans three processes. Final RSS above is about 250 ms after dropping the direct runtime/work references; native libraries and module caches may remain loaded.

| Implementation | After 1 call MiB | After 20 calls MiB | After 50 calls MiB | After 100 calls MiB |
|---|---:|---:|---:|---:|
| native-pandas | 84.0–84.8 | 86.0–86.2 | 86.0–86.2 | 86.0–86.2 |
| native-pandas-one-blas-thread | 84.4–84.7 | 85.8–86.0 | 85.8–86.0 | 85.8–86.0 |
| node-pandas | 400.6–404.8 | 418.4–439.2 | 418.5–439.6 | 418.6–439.7 |
| bun-pandas | 416.9–429.7 | 376.6–416.6 | 386.1–399.2 | 416.3–426.5 |
| node-arquero | 130.7–131.3 | 405.7–447.6 | 427.6–435.9 | 439.8–460.4 |
| bun-arquero | 89.5–92.0 | 175.5–216.2 | 175.0–216.7 | 202.5–231.3 |

Pandas retains its interpreter between calls; Arquero retains its JS module. Data are read and parsed anew. This comparison checks whether startup/working-set tradeoffs persist through a longer sequence. It does not establish unbounded growth, a leak, a guaranteed plateau or a production cap. DuckDB worker-per-command costs remain in the separate 20-call command cohort. Native/JS/Pyodide boundaries, sandbox limitations and thread settings are unchanged. Process CPU includes imports, file transfer, serialization and output writing; operation CPU excludes final artifact writing.

[All process records and checkpoints](dataframe-sustained-summary.json) · [Frozen workload receipt](dataframe-sustained-receipt.json) · [Independent checks](dataframe-sustained-integrity.json).
