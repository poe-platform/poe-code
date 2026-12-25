# Repeated 720p video conversion — interim

12/12 successful processes of 12 planned, with 240 independently decoded outputs. Each route targets three separate processes performing twenty conversions each. Fewer than three successful processes is provisional; one process is not twenty independent peak-memory samples.

Uses the same twelve moving 1280×720 YUV420p frames, 8 fps, libx264 ultrafast/CRF 18 and one requested encoding thread as the [cold video cohort](VIDEO-CURRENT.md). The imported module and command are reused. Each call uses a fresh SafeFS, drains registered cleanup and destroys that filesystem. Normal implementation behavior remains intact, including disposable workers where used.

Ranges describe the separate process observations. Peak RSS is the kernel whole-process high-water mark. Final idle RSS is a point reading at least 32 seconds after dropping command and input references; module caches may remain. No forced GC. Total CPU includes all twenty calls and the process lifetime. First/later execute CPU uses process-local counters around the command call, excluding import, per-call filesystem setup and output capture.

| Route | Successful / attempted / planned processes | Peak RSS MiB | Idle RSS MiB | Total CPU s | First execute CPU s | Later execute median CPU s | Settled RSS drift MiB |
|---|---:|---:|---:|---:|---:|---:|---:|
| node-upstream-wasm | 3 / 3 / 3 | 632.9–655.7 | 417.9–436.0 | 9.9759–10.1081 | 1.0207–1.0707 | 0.4412–0.4452 | 42.8–59.3 |
| bun-upstream-wasm | 3 / 3 / 3 | 512.6–605.2 | 207.4–208.6 | 12.5731–13.0755 | 1.0317–1.0883 | 0.5584–0.5803 | 0.8–33.7 |
| node-published | 3 / 3 / 3 | 768.5–948.7 | 663.0–769.5 | 12.9421–13.2079 | 1.3748–1.4179 | 0.5049–0.5143 | 31.2–73.8 |
| bun-published | 3 / 3 / 3 | 770.3–855.6 | 283.0–285.4 | 13.4855–13.7732 | 1.3602–1.3871 | 0.5621–0.5990 | 94.3–226.4 |

Settled drift is the median of the last five post-call RSS readings minus the first five. It is not a leak rate. Every output is independently decoded after measured process exit: all frames, dimensions, timestamps and three pixel planes must pass the same oracle. The two preserved outputs of the first successful process per route are evidence samples, not the extent of validation.

A sampled 4 GiB stop protects the audit host; a stopped run is not an engine OOM or successful peak measurement. Later processes are skipped if the first repeated workload fails. Native FFmpeg CLI is not included because twenty executable invocations would not reuse a single engine process.

Exact input, engine, runtime and harness hashes: [receipt](video-repeat-receipt.json). Per-process values and all failed keys: [results](video-repeat-summary.json). These observations do not qualify long-duration streaming or arbitrary codecs.
