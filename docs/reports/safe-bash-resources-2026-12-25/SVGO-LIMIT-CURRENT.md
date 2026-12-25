# SVGO default-limit recheck — interim

The first observed failure was on Bun; subsequent Node/Bun trials also failed with `Node active execution time limit exceeded`. All failed attempts remain in the paired cohort and contribute no successful cost. These separate repetitions use the exact same published artifacts, SVG fixture, options and driver; they do not replace those attempts.

| Runtime | Successful rechecks / attempted | Peak RSS range MiB | Median whole-process CPU seconds |
|---|---:|---:|---:|
| bun | 10 / 10 | 430.3–538.3 | 3.4199 |
| node | 9 / 10 | 134.8–140.3 | 0.7460 |

A separate node recheck also failed the same active-time limit: `svgo-limit-recheck-01-node`. It used 0.8659 seconds of whole-process CPU. This confirms that the observed failure is not limited to Bun; the failed result is excluded from the successful diagnostic ranges above.

The exact pinned SVGO 0.0.48 source sets a 1000 ms active-execution limit and 5000 ms deadline for Node guest 0.0.61. That guest accounts active segments using elapsed `performance.now()` and excludes host-call segments. This differs from the kernel process user + system CPU in the table, which includes startup, compilation, host operations and all process threads. Whole-process CPU above one second therefore does not mean the guest limit failed.

The first Bun failure began with CPU pressure `some avg10=40.04` and ended at `45.83` on the shared host. That is consistent with descheduling affecting elapsed time, but it does not isolate the cause. The unchanged rechecks establish repeatable successful work under later conditions; they do not prove the limit is reliable under all host load. No limit was raised and no package source changed.

For inclusion, preserve the observed default-limit failure alongside successful resource costs. A one-fixture ten-run success is not a worst-case memory or timeout guarantee. The human runtime table now displays failed counts and exact failed run keys; a check against the real failed record first rejected the old omission and passes the updated report.

Evidence: svgo-limit-recheck-receipt.json contains hashes and exact source excerpts; svgo-limit-recheck-summary.json lists every diagnostic run. Original stderr, host pressure, telemetry and qualification are retained under runs/runtime-pair-cold-04-bun-svgo/.

Currently observed paired-cohort failures: 3. These are independent of the 20 diagnostic rechecks above.

- `runtime-pair-cold-04-bun-svgo`
- `runtime-pair-cold-08-bun-svgo`
- `runtime-pair-cold-08-node-svgo`

Supporting evidence: [svgo-limit-recheck-receipt.json](svgo-limit-recheck-receipt.json).
