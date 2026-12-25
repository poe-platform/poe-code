# Same complete pipeline across five deployment routes — interim

Every route runs `grep '^00 ' /text.txt | sort -r > /out.txt` against the same 1 MiB or 16 MiB source. The output is compared byte-for-byte after process exit. This measures one process executing the complete pipeline, including parsing, piping and filesystem redirection. Individual command peaks are not added.

The JS routes import the command-free `/shell` export and register exactly grep and sort. Native Rust is a standalone frozen build; Node/Bun Rust/WASM load the same-source WASM build with JS fallback prohibited. These deployment boundaries differ, and the comparison does not isolate instruction-set overhead.

Cells show kernel process peak RSS range MiB / median total process CPU seconds, with valid / attempted cold trials. Fewer than ten remains provisional.

| Input | Published JS · Node | Published JS · Bun | Native Rust | Rust/WASM · Node | Rust/WASM · Bun |
|---|---:|---:|---:|---:|---:|
| 1 MiB | 130.2–132.3 / 0.3169 (valid 10/10) | 92.0–104.1 / 0.2323 (valid 10/10) | 19.8–20.2 / 0.0056 (valid 10/10) | 241.4–243.6 / 0.3340 (valid 10/10) | 379.4–401.6 / 0.5751 (valid 10/10) |
| 16 MiB | 185.8–203.4 / 0.4403 (valid 10/10) | 203.5–220.2 / 0.3844 (valid 10/10) | 77.4–77.8 / 0.0389 (valid 10/10) | 330.0–364.6 / 0.4409 (valid 10/10) | 445.7–517.2 / 0.7117 (valid 10/10) |

The grep stage reduces the data before sort. A successful 16 MiB input pipeline is therefore not evidence that default Rust sort can directly sort all 16 MiB; its separate unfiltered case reaches the configured filesystem-operation limit.

The script intentionally writes a file in every implementation. This is the requested workload, unlike the excluded older native-v2 harness that added a file redirection solely to capture stdout. Source buffers remain alive for the run. Input/output/operation ceilings retain the documented route-specific options; no failure is ranked as a low-memory success.

Exact script, fixture, implementation, driver and compiler hashes are recorded in matched-pipeline-receipt.json and its referenced receipts. The earlier root-versus-selected-entry comparison remains in SHELL-PIPELINE-CURRENT.md; it is not pooled into these fresh trials.

Supporting evidence: [matched-pipeline-receipt.json](matched-pipeline-receipt.json).
