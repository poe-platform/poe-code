# Native upstream command references — interim

These standalone native executables process the same input bytes and operation arguments used by the WASM workloads. They read host files directly. Their costs omit the JavaScript host, input copies, SafeFS, worker protocol and command budgets. They are separate deployment references, not production replacements or isolated measurements of WASM overhead.

| Native engine / version | Workload | Valid cold trials | Peak RSS range MiB | Median CPU seconds |
|---|---|---:|---:|---:|
| mutool · mutool version 1.23.10 | 3 PDF pages at 96 dpi | 10 | 13.9–14.4 | 0.0478 |
| mutool · mutool version 1.23.10 | 12 PDF pages at 96 dpi | 10 | 14.0–14.4 | 0.1767 |
| jq · jq-1.7 | 1k JSON rows | 10 | 3.5–3.6 | 0.0023 |
| jq · jq-1.7 | 4k JSON rows | 10 | 5.3–5.5 | 0.0050 |
| fc-scan · fontconfig version 2.15.0 | 1 font file | 10 | 5.0–5.1 | 0.0049 |
| fc-scan · fontconfig version 2.15.0 | 8 font files | 10 | 5.0–5.1 | 0.0060 |
| fc-scan · fontconfig version 2.15.0 | 32 font files | 10 | 5.0–5.3 | 0.0089 |

Counts below ten are provisional. Every page is independently decoded with Pillow and checked against the frozen known-content raster reference; the reference PDF renderer is the same native engine. JSON results are independently computed in Python. Font metadata and file counts match the previously frozen oracle. Validation is outside measured processes.

Exact executable and dynamic-library hashes and engine versions are in native-cli-receipt.json. No native programs were installed. OS page caches are not flushed: cold means a new engine process, not cold storage. Engine versions can differ from the packaged WASM ports. Whole-process native CLI cost must remain separate from the custom native Rust compatibility engine.

Supporting evidence: [native-cli-receipt.json](native-cli-receipt.json).
