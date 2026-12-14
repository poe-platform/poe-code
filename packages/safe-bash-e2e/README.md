# Safe Bash workflow and benchmark suite

Check whether a complete shell workflow behaves as expected across Safe Bash backends. This optional suite follows command pipelines through their output, filesystem effects, and cancellation, helping you find integration problems that an individual command test would miss.

Use its benchmark scenarios when you need measurements for a particular workload. Keep functional comparisons and performance results separate: a faster run is useful only after checking that it did the intended work.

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

## Behavior and limits

This is an optional on-demand suite; it is not part of the default unit or release pipeline. Native comparisons require the relevant tools. Rust/Wasm cases with supplied filesystems or JavaScript commands require WebAssembly Promise Integration; Node 24 uses `--experimental-wasm-jspi`. `SAFE_BASH_E2E_FORCE_NATIVE=0` permits the TypeScript companion. Benchmarks describe the measured workload and environment, not universal speed or compatibility.

See [the harness](src/harness.ts) and [benchmark CLI](src/bench-cli.ts) for available controls.
