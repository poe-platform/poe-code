# Repeated browser dataframe work and natural retained memory

Each fresh Chromium session performs twenty identical 100,000-row CSV operations using the matching Pyodide 314.0.8 runtime and wheels, or the frozen Arquero bundle. All twenty complete 127-group count/sum results are checked. After application references are dropped, the page stays open for thirty seconds without forced GC. Module caches remain in that page; no runtime unloading or memory-release guarantee is implied.

These are three independent session replicates per engine, not sixty independent peak samples. Each table range covers those sessions. **PSS is sampled across the dedicated browser process tree**; summed RSS and observed CPU are also preserved. Browser launch, screenshots, server/orchestration and cleanup are outside the window. Initialization, all work and artifact uploads, plus natural idle are inside.

| Library / implementation | Qualified sessions | Peak PSS · MiB | Final PSS · MiB | Observed total CPU · s | First call elapsed · ms | Median calls 2–20 elapsed · ms |
|---|---:|---:|---:|---:|---:|---:|
| Arquero 8.0.3 · JavaScript | 3/3 | 609.4–613.2 | 394.6–398.6 | 1.910–2.000 | 60.3–62.0 | 40.5–42.7 |
| Pandas 3.0.2 · C/WASM in Pyodide | 3/3 | 621.6–715.2 | 518.4–611.7 | 6.330–6.870 | 73.2–82.2 | 37.0–41.6 |
| Polars 1.33.1 · Rust/WASM in Pyodide | 3/3 | 985.9–1075.3 | 746.5–847.1 | 5.960–6.680 | 111.1–116.1 | 65.7–67.5 |

Final PSS is the last sampled point after the thirty-second idle event, not a second peak or an allocation total. If that sample lacks any process PSS, it has no final-PSS value. The browser runtime, imported modules, compiled code and document still exist. Memory that remains here is not by itself a leak. Operation values are browser elapsed time, including fresh local CSV fetch/parse/query work, not CPU. Total observed process-tree CPU covers the whole measured window, including initialization and idle background activity.

The browser sampler verifies all CDP-reported processes, recomputes tree sums and counter growth, and retains actual sample intervals and missing-PSS counts. PSS apportions shared pages; RSS double-counts shared pages. Sampling may miss transient peaks and short-lived processes. These figures cannot be pooled with kernel Node/Bun process peaks or the earlier fresh one-call browser cohorts.

[Per-session measurements](dataframe-browser-repeat31408-summary.json) · [Frozen recipe](dataframe-browser-repeat31408-cohort-receipt.json) · [Full output evidence](dataframe-browser-repeat31408-output-evidence.json) · [Matching-release cold browser measurements](DATAFRAME-BROWSER-RELEASE31408-CURRENT.md).
