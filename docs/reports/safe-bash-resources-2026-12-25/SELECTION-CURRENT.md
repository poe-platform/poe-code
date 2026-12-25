# Selecting a lean configuration — observed thresholds and tradeoffs

Start with required capabilities and compatibility, then use the relevant workload and lifecycle measurements. These tables summarize the current command matrix; they do not guarantee a deployment limit. A maximum observed over ten cold processes can be exceeded by a different input, concurrency, allocator state or host. Reserve operational headroom from deployment tests instead of treating these thresholds as safe memory caps.

The threshold table counts complete, ten-success workload cells whose **largest observed whole-process RSS** stayed at or below each value. Each command/profile counts once for its route. Two provisional SVGO cells are excluded; failed qualifications receive no cost. Route coverage differs, so counts are not overall rankings. A host-backed adapter can perform little local work while an external service incurs unmeasured costs.

| Implementation / host | Complete workload cells | ≤128 MiB | ≤256 MiB | ≤512 MiB | ≤1,024 MiB | Incomplete cells excluded |
|---|---:|---:|---:|---:|---:|---:|
| Published JS/TS · Node | 176 | 138 | 161 | 176 | 176 | 1 |
| Published JS/TS · Bun | 176 | 146 | 164 | 173 | 176 | 1 |
| Native Rust · direct output | 142 | 141 | 142 | 142 | 142 | 0 |
| Rust/WASM · Node | 140 | 0 | 138 | 140 | 140 | 0 |
| Rust/WASM · Bun | 42 | 0 | 0 | 42 | 42 | 0 |
| Upstream WASM · Node | 29 | 9 | 15 | 25 | 27 | 0 |
| Upstream WASM · Bun | 29 | 9 | 12 | 22 | 26 | 0 |

Native Rust values describe the standalone reference executable, without a Node host or integration bridge. The JS/TS column identifies the published API route and may call native/WASM kernels. Rust compatibility behavior can differ from upstream engines, including document layout and unavailable commands. These labels and the [implementation evidence](IMPLEMENTATIONS-CURRENT.md) must remain attached to the numbers.

For Node versus Bun, the paired cohort has 174 complete workload pairs with matching drivers and inputs. Each classification below uses maximum observed peak RSS and median total process CPU. It is descriptive, unweighted and workload-specific; a small numerical advantage is not a statistical finding.

| Observed relationship | Workload pairs |
|---|---:|
| Node has lower maximum peak and lower median CPU | 10 |
| Bun has lower maximum peak and lower median CPU | 148 |
| One runtime has lower maximum peak, the other lower median CPU | 16 |
| At least one exact metric tie | 0 |

The following tradeoffs have the largest multiplicative peak difference among complete paired workloads. CPU and RSS range relations compare full observed min–max intervals; overlap is shown explicitly. No causal explanation or universal runtime recommendation follows from this ordering. Ratios are Bun divided by Node.

| Workload / profile | Lower observed peak | Lower median CPU | Bun/Node peak ratio | Bun/Node CPU ratio | RSS ranges | CPU ranges |
|---|---|---|---:|---:|---|---|
| diff3 / small | bun | node | 0.557 | 1.137 | bun-lower | overlap |
| audio / small | node | bun | 1.626 | 0.887 | overlap | overlap |
| html-to-markdown / small | bun | node | 0.681 | 1.028 | bun-lower | overlap |
| pdfinfo / small | node | bun | 1.406 | 0.940 | overlap | overlap |
| htmlq / small | bun | node | 0.772 | 1.428 | bun-lower | node-lower |
| diffpdf / small | bun | node | 0.867 | 1.214 | bun-lower | node-lower |
| xq / small | bun | node | 0.873 | 1.250 | bun-lower | node-lower |
| mdq / small | bun | node | 0.874 | 1.062 | bun-lower | overlap |
| git / small | node | bun | 1.125 | 0.860 | node-lower | bun-lower |
| pdftk / small | bun | node | 0.890 | 1.158 | bun-lower | overlap |
| xz / small | node | bun | 1.108 | 0.896 | overlap | overlap |
| pdfunite / small | bun | node | 0.938 | 1.144 | bun-lower | overlap |
| imagemagick / small | node | bun | 1.060 | 0.729 | overlap | bun-lower |
| ast-grep / small | node | bun | 1.023 | 0.917 | overlap | overlap |
| pptx / small | bun | node | 0.984 | 1.033 | overlap | overlap |

Use the lifecycle-specific evidence before deciding: [cold command table](DECISION-MATRIX-CURRENT.md), [50/100-call retention](RETENTION-CURRENT.md), [three-process retention repeats](RETENTION-REPEAT-CURRENT.md), [actual simultaneous calls](CONCURRENCY-CURRENT.md), [same SQL workloads](SQL-MATCHED-CURRENT.md) and [specific missing/alternate WASM engines](CANDIDATES-CURRENT.md). Cold peak, retained RSS and repeated-call CPU can favor different choices. Individual package peaks cannot be summed to predict a combined shell.

```mermaid
flowchart LR
  A[Required capability and fidelity] --> B[Matching input and workload]
  B --> C[Cold or repeated process lifetime]
  C --> D[Observed peak and CPU tradeoff]
  D --> E[Combined deployment and concurrency test]
```

[All derived classifications](selection-summary.json) · [Independent recomputation](selection-integrity.json). The initial report remains preserved, and the audit continues through 25 December 2026, 16:36:17 UTC.
