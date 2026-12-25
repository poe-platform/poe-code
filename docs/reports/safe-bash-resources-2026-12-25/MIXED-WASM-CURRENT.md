# Seven WASM libraries in the same process

A fresh process uses 7zip, libvips, MuPDF, Typst, Pandoc, DuckDB and LibreOffice once each on their frozen small workloads. Each call creates and destroys its own SafeFS session. Normal package module/asset caches remain in the process. Operation order is shuffled across trials and matched within adjacent Node/Bun pairs. All seven outputs must pass independent complete-output checks before a combined cost qualifies.

This measures a real combined workload; it does not add isolated engine peaks. Package-specific input sizes differ, as recorded in the [frozen recipes](mixed-wasm-run-receipt.json). The documented individual feature/layout boundaries still apply. The engines execute sequentially; this is not concurrent execution or a single shared shell/session.

| Host | Qualified cold processes | Whole-process peak RSS range · MiB | Median total process CPU · s |
|---|---:|---:|---:|
| node | 10/10 | 1331.6–1669.2 | 8.686 |
| bun | 10/10 | 1723.0–2241.7 | 11.570 |

## Five mixed cycles in each process

Each repeated process runs all seven tasks five times, for 35 independently validated outputs. Three process replicates per host are targeted. After command/session references are dropped, the process idles for thirty seconds without forced GC. Module/asset caches remain. Each library call retains the original 250 ms operation settlement and 500 ms disposal settlement; those intervals are inside the measurement.

| Host | Qualified repeated processes | Peak RSS range · MiB | Total process CPU range · s | RSS after final natural idle · MiB |
|---|---:|---:|---:|---:|
| node | 3/3 | 1852.1–2166.8 | 37.416–40.301 | 976.3–1069.9 |
| bun | 2/3 | 2610.7–2682.2 | 53.198–53.651 | 767.1–780.3 |

Per-command observations in the [full summary](mixed-wasm-summary.json) show whole-process CPU used between each task’s entry and completed session disposal, plus RSS at that endpoint. They include setup, input loading, lazy initialization, work, output capture and cleanup. They are not marginal package allocations, per-command kernel peak measurements or the same boundary as execution-only CPU in other studies. The final idle value is a point reading, not a peak or proof of complete memory release.

A sampled 4 GiB collector stop is separate from each library’s own limits. Any failed combined attempt remains excluded with its earlier outputs and measurements preserved. Low-memory failed starts never become successful costs. Cold and repeated observations remain separate from the existing individual-library tables. [Individual cold costs](DECISION-MATRIX-CURRENT.md) · [Individual sustained use](RETENTION-CURRENT.md) · [Actual simultaneous calls](CONCURRENCY-CURRENT.md).

Failed repeated attempt: `mixed-wasm-repeat5-03-bun`.

The repeated bun attempt `mixed-wasm-repeat5-03-bun` crossed the **4 GiB audit RSS guard** and was stopped. The kernel had observed 4118.0 MiB before termination. This is a failed workload and a lower bound for completion, not an engine OOM or a successful cost included in the table above.

[Independent stop investigation](mixed-wasm-bun-stop-diagnostic.json) validates all 34 completed task outputs; the last LibreOffice call remained incomplete. The primary qualification stays failed. Separately declared higher-guard diagnostics never replace it.

The repeated cohort uses three declared task orders, matched between Node and Bun. Each process repeats its chosen order unchanged for five cycles. Those process ranges include order variation; they do not assume order-independent memory cost.

[Higher-guard observer controls](MIXED-WASM-DIAGNOSTIC-CURRENT.md) repeat the exact failed order with unchanged engine settings. Their separate 6 GiB audit guard and telemetry-on/off outcomes are diagnostic evidence, not replacements for the failed 4 GiB primary run.

## One matched-order memory trace

This selected Node/Bun pair contains the stopped Bun attempt. Each curve uses its own external Linux sample clock; no Bun telemetry-clock alignment or additive peak estimate is used. Trailing zero-RSS samples after process exit are omitted from the drawn line, with all raw points preserved in the [plot data](mixed-memory-plot-data.json).

![Sampled RSS and kernel peaks for the same seven-library task order](mixed-memory-matched-order.png)

[Vector figure](mixed-memory-matched-order.svg) · [Independent plot verification](mixed-memory-plot-integrity.json).

[CPU by task during combined use](MIXED-CPU-CURRENT.md) keeps first task intervals separate from per-process medians of calls 2–5. These intervals include setup and cleanup and may include background CPU from earlier tasks.
