# Process and subprocess accounting boundary

On this Linux host, the audit launcher’s `wait4` result includes CPU used by descendants that the measured process waits for. Its RSS high-water mark can also come from a waited descendant: it is the largest individual process peak, not the sum of simultaneously resident processes. Worker threads share their parent process and remain inside its process memory boundary.

Nine synthetic controls used the unchanged audit launcher: three processes each with zero, one or two waited subprocesses. The parent touches 16 MiB; each child execs a fresh image and touches 64 MiB. All allocations overlap. These controls are separate from library performance cells.

| Waited subprocesses | Trials | Kernel peak RSS range · MiB | Sampled complete tree PSS range · MiB | Median launcher CPU · s | Median parent-only CPU · s |
|---|---:|---:|---:|---:|---:|
| 0 | 3 | 17.7–17.7 | 16.1–16.1 | 0.0433 | 0.0428 |
| 1 | 3 | 65.2–65.2 | 80.2–80.2 | 0.1764 | 0.0432 |
| 2 | 3 | 65.2–65.2 | 144.3–144.3 | 0.3079 | 0.0432 |

```mermaid
flowchart TD
  P[Parent: 16 MiB touched payload] --> A[Child A: 64 MiB touched payload]
  P --> B[Child B: 64 MiB touched payload]
  A --> W[wait4: largest individual RSS peak]
  B --> W
  P --> T[Simultaneous process-tree samples]
  A --> T
  B --> T
```

The two-child control reports roughly 65 MiB through `wait4`, while observed simultaneous tree PSS is about 144 MiB. PSS sampling can miss short peaks; the number establishes a different boundary, not an exact tree high-water mark. The reported CPU agrees with parent CPU plus waited-child CPU.

Use a process-tree measurement for a deployment that launches subprocesses. Do not sum unrelated per-process peaks or treat a `wait4` peak as aggregate tree memory. The [Playwright measurements](PLAYWRIGHT-CURRENT.md) already keep its controlling process and sampled Chrome tree separate. Daemons that are neither descendants nor waited for are outside the launcher’s accounting. These controls do not establish which uninstrumented third-party binaries might spawn children.

[Raw controls, samples and exact launcher/compiler identities](wait4-boundary-diagnostic.json) · [Control source](wait4-boundary.c) · [Original launcher source](launch.c). No production engine or historical measurement was changed.

[Sampler and control qualification source](qualify-wait4-boundary.py) records the actual fresh-process launch, complete process-tree samples and checked resource identities. Its compiled binaries are omitted from this report.
