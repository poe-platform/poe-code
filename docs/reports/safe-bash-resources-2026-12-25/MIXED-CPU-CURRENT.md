# CPU by task during repeated combined use

Whole-process CPU between each mixed-start and mixed-finished mark, including task input/SafeFS setup, lazy initialization, work, output capture and session disposal. First occurrence need not be the first process task. Later medians use cycles2–5 per independent process, then ranges across successful process replicas. Failed combined processes are excluded; this is conditional on complete successful work. Not per-task peak memory or execution-only CPU.

CPU is user plus system time in seconds, including all threads in the measured process. A task interval may include background work or garbage collection caused by earlier tasks. These measurements do not assign that CPU exclusively to an engine or count individual calls as independent processes. The original two-second/final thirty-second idle policies and 250/500 ms per-task settlement intervals remain unchanged.

## Small input cohort

Each cell shows the range across successful process replicas. “Later” is each process’s median of calls 2–5; the range is not pooled from individual calls.

| Task | Node first interval · s | Node later median · s | Bun first interval · s | Bun later median · s |
|---|---:|---:|---:|---:|
| 7zip | 0.231–0.281 (n=3) | 0.192–0.229 (n=3) | 0.366–0.576 (n=2) | 0.249–0.259 (n=2) |
| libvips | 0.361–0.478 (n=3) | 0.307–0.365 (n=3) | 0.565–0.576 (n=2) | 0.402–0.423 (n=2) |
| mupdf | 0.332–0.384 (n=3) | 0.146–0.151 (n=3) | 0.459–0.486 (n=2) | 0.307–0.329 (n=2) |
| typst | 0.645–0.694 (n=3) | 0.566–0.660 (n=3) | 0.920–1.146 (n=2) | 0.874–0.901 (n=2) |
| pandoc | 1.231–1.463 (n=3) | 1.325–1.521 (n=3) | 2.318–2.372 (n=2) | 2.355–2.397 (n=2) |
| duckdb | 1.528–1.707 (n=3) | 1.027–1.181 (n=3) | 2.126–2.181 (n=2) | 1.292–1.315 (n=2) |
| soffice | 3.831–4.001 (n=3) | 3.478–3.905 (n=3) | 4.498–4.619 (n=2) | 4.628–4.749 (n=2) |

Excluded incomplete combined processes: `mixed-wasm-repeat5-03-bun`. Their earlier completed work remains in the stopped-run investigation and does not enter this successful-process table.

## Large input cohort

Each cell shows the range across successful process replicas. “Later” is each process’s median of calls 2–5; the range is not pooled from individual calls.

| Task | Node first interval · s | Node later median · s | Bun first interval · s | Bun later median · s |
|---|---:|---:|---:|---:|
| 7zip | 0.762–0.797 (n=3) | 0.639–0.705 (n=3) | 0.925–1.140 (n=3) | 0.988–0.991 (n=3) |
| libvips | 0.656–0.717 (n=3) | 0.527–0.569 (n=3) | 0.768–0.989 (n=3) | 0.615–0.657 (n=3) |
| mupdf | 0.545–0.642 (n=3) | 0.438–0.459 (n=3) | 0.942–1.142 (n=3) | 0.953–0.979 (n=3) |
| typst | 0.934–1.060 (n=3) | 0.892–0.989 (n=3) | 1.164–1.226 (n=3) | 1.174–1.389 (n=3) |
| pandoc | 2.535–2.745 (n=3) | 2.588–2.634 (n=3) | 3.269–3.400 (n=3) | 3.452–3.520 (n=3) |
| duckdb | 1.387–1.767 (n=3) | 1.017–1.049 (n=3) | 2.126–2.186 (n=3) | 1.317–1.349 (n=3) |
| soffice | 4.134–4.298 (n=3) | 3.984–4.028 (n=3) | 5.288–5.553 (n=3) | 5.333–5.600 (n=3) |

[Whole-process peaks and repeated use](MIXED-WASM-CURRENT.md) · [Larger workload](MIXED-WASM-LARGE-CURRENT.md) · [All per-process task intervals](mixed-cpu-summary.json).
