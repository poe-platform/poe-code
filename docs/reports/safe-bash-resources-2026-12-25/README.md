# Safe Bash memory and CPU audit

[Open the interactive tables](report-preview.html) · [Read the findings](INDEX-CURRENT.md) · [Command table: TypeScript, native Rust and WASM](DECISION-MATRIX-CURRENT.md) · [Additional implementations](CANDIDATES-CURRENT.md) · [All 230 packages](COVERAGE-CURRENT.md)

**Final 24-hour report.** Measurements and validation ran from 24 December 2026 at 16:36:17 UTC through 25 December 2026 at 16:36:17 UTC. All eleven scheduled stability checkpoints completed. The initial December 24 report is preserved.

The report accounts for 230 frozen source packages: 199 with direct measurements, 29 shared helpers with measured callers and recorded execution evidence, and two development/demo packages. It contains 184 command rows, 736 implementation cells and 58 additional candidate-workload rows. Failed, provisional and unavailable comparisons remain explicit.

Each table identifies the workload, implementation and host. Memory is kernel peak RSS in MiB; CPU is consumed user plus system time in seconds. Startup is included in cold measurements. Browser process-tree sampling and repeated-call costs have separate views. Shared helper peaks are not additive, and standalone native Rust excludes a JavaScript integration host. For subprocess accounting, see the [measured boundary controls](PROCESS-BOUNDARY-CURRENT.md).

Start with the [inclusion recommendations](INDEX-CURRENT.md) and [observed thresholds](SELECTION-CURRENT.md), then inspect the matching input size, output fidelity and process lifetime. Maximum observed memory is not a guaranteed deployment cap. The frozen artifacts are identified by version and hash; results do not silently follow later source changes.

Download [commands](command-matrix.csv), [candidates](candidate-matrix.csv), [optional guest libraries](guest-library-matrix.csv) or [package coverage](package-index.csv) as CSV. The interactive HTML works offline and makes no network requests.

Exact artifacts, input descriptions, output checks, failed attempts and compressed raw evidence accompany the tables. [Ten standalone verifiers](delivery-closure-integrity.json) passed on Python 3.11 using only copied report files, without installed engines or network access. For example, run `python3 -I verify-distributed-costs.py .` from this directory. That verifier recomputes process costs; semantic output, browser and helper-execution evidence retain their separate checks.

Supplementary documents retain their original snapshot timestamps and interim labels to preserve dated evidence. This README, the [final index](INDEX-CURRENT.md) and the interactive view are the final entrypoints. The [finalization receipt](report-finalization.json) records the completed window; publication is a separate delivery step.
