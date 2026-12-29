# Safe Bash workflow and benchmark suite

Check whether a complete shell workflow behaves as expected across Safe Bash backends. This optional suite follows command pipelines through their output, filesystem effects, and cancellation, helping you find integration problems that an individual command test would miss.

Use its benchmark scenarios when you need measurements for a particular workload. Every standard scenario checks exit status, diagnostics, expected output, and relevant file effects during warmups and measured iterations. Archive roundtrips extract and compare the restored files. A failed check rejects the run; timings include these checks and should only be compared between runs using the same workload revision.

```mermaid
flowchart LR
    A["Workflow and fixture files"]
    B["Selected shell backend"]
    C["Behavior checks and timing measurements"]
    A --> B --> C
```

- Shell syntax, jobs, redirection, and command composition.
- Data, document, archive, media, and filesystem workflows.
- Explicit TypeScript or Rust/Wasm backend selection.
- Native command comparisons where the required tools are available.
- Repeated benchmark runs and stored-result comparisons.

## Use it

From a prepared repository checkout:

```sh
npm --workspace=safe-bash-e2e test
npm --workspace=safe-bash-e2e run bench -- --out-dir ../../out/safe-bash-benchmarks
```

Set `SAFE_BASH_E2E_BACKEND=rust` to select Rust/Wasm. Use the benchmark CLI’s `--linux-commands` mode for native comparisons and verify exit status, output, and file effects before comparing timings.

Measure remote-filesystem pressure around a command with `measureFilesystem`:

```ts
import { measureFilesystem } from "safe-bash-e2e/io-measurement";

// Seed fixtures and warm the command before attaching to its exclusive filesystem.
const measurement = measureFilesystem(fs, { latencyMs: 5 });
try {
  await runCommand();
} finally {
  try {
    await cleanupCommand();
  } finally {
    measurement.restore();
  }
}
console.log(JSON.stringify(measurement.snapshot(), null, 2));
// Validate output and dispose the filesystem after restoring its methods.
```

The JSON reports calls and failures by operation, actual read/write bytes, transfer-size
buckets, exact repeated read ranges, peak concurrent operations, and per-inode input
and anonymous-scratch traffic. Failures include rejected capability probes such as
`ENOTSUP`; they do not necessarily mean the command failed.
Publication bytes mean chunks consumed by the backend;
they do not prove a successful commit. Child fast paths and publication are included
in aggregates but have no per-inode attribution. Paths are first observed spellings.
File attribution follows retained inode object identity; aliases can appear separately.
File and range detail each retain at most 10,000 entries; truncation is explicit and
aggregate call/byte counts remain complete. Repeated ranges identify opportunities
to investigate, not proof that a read was redundant across mutations or handles.

`latencyMs` adds a simulated delay to each asynchronous filesystem method. These
are API calls, not database-query counts; backend caching, batching, and internal
queries require separate backend instrumentation. Inclusive operation timings can
overlap. Wrapping methods adds overhead and changes promise identity and synchronous
fast-path behavior, so compare outputs with an uninstrumented run and keep native
timings separate. Use an exclusively owned filesystem and await all work before
restoring it; fixture setup and validation otherwise inflate the reported traffic.

## Behavior and limits

This is an optional on-demand suite; it is not part of the default unit or release pipeline. Native comparisons require the relevant tools. Rust/Wasm cases with supplied filesystems or JavaScript commands require WebAssembly Promise Integration; Node 24 uses `--experimental-wasm-jspi`. `SAFE_BASH_E2E_FORCE_NATIVE=0` permits the TypeScript companion. Benchmarks describe the measured workload and environment, not universal speed or compatibility.

Stored-run comparisons require unique scenario names within each run and the same names in both runs, in any order. Duplicate names fail with the name and affected input (baseline or candidate) before producing a comparison report. A mismatch reports the names missing from each run and fails without producing a comparison report; added or removed workloads cannot count as a speedup.

Total-duration speedup compares the sums of per-scenario mean durations, representing one execution of each scenario regardless of sample counts. Raw run durations still include all measured iterations and describe measurement cost.

See [the harness](src/harness.ts) and [benchmark CLI](src/bench-cli.ts) for available controls.
