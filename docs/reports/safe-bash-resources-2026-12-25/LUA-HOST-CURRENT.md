# Lua-to-JavaScript callbacks: direct binding costs

Each identical Lua program creates ASCII user/group strings, makes one host callback per row to the exposed JavaScript uppercase function, and returns every transformed row. Both bindings execute the same host function. Callback counts are asserted inside the process and every returned byte is checked independently outside it. This is different work from [internal Lua sort/pattern/coroutine tasks](LUA-WORK-CURRENT.md), which do not call an application-provided JavaScript function. The [selected import diagnostic](LUA-IMPORTS-CURRENT.md) separately shows that compiled coroutine handling still calls JavaScript runtime helpers.

Each cell is **whole-process kernel peak RSS min–max MiB / median user + system CPU seconds (successful/attempted cold processes)**. Startup, engine initialization, source compilation, program/host calls and output writing are included. Ten successful samples qualify a complete cell; fewer remain provisional. Cold means a fresh process, not an empty OS cache.

| Interpreter / host | 1,024 callbacks | 16,384 callbacks | 65,536 callbacks |
|---|---:|---:|---:|
| Fengari JS · Node | 79.0–84.5 / 0.0916 (10/10) | 100.4–106.9 / 0.2654 (10/10) | 204.8–209.6 / 0.6662 (10/10) |
| Wasmoon WASM · Node | 74.5–75.6 / 0.0760 (10/10) | 74.7–76.6 / 0.1361 (10/10) | 81.3–87.7 / 0.2817 (10/10) |
| Fengari JS · Bun | 57.7–60.2 / 0.0836 (10/10) | 92.5–100.3 / 0.3380 (10/10) | 168.7–177.6 / 0.7661 (10/10) |
| Wasmoon WASM · Bun | 61.7–63.5 / 0.0712 (10/10) | 122.8–126.2 / 0.2404 (10/10) | 168.4–178.5 / 0.4051 (10/10) |

No native CLI value is assigned: an internal Lua/C uppercase function would cross a different boundary. Wasmoon executes the Lua program in actual WASM; only the explicitly exposed host function runs in JavaScript. Fengari implements Lua in JavaScript and still crosses its Lua value/stack API for each host call.

## Repeated calls in one interpreter

Each route has three independent processes, each running twenty 16,384-callback programs in one interpreter, with source compilation and output writing per call. All 327,680 host invocations per process and every output file are checked. The final RSS observation is about 250 ms after closing/dropping interpreter references; default GC only, no forced collection.

| Route | Processes | Peak RSS MiB | Total CPU s | First operation CPU s | Later median CPU s | Final RSS MiB |
|---|---:|---:|---:|---:|---:|---:|
| Fengari JS · Node | 3/3 | 250.1484–304.4141 | 2.5990–3.0663 | 0.1768–0.2361 | 0.1143–0.1331 | 247.6562–302.4922 |
| Wasmoon WASM · Node | 3/3 | 145.0430–147.0742 | 0.8856–0.9405 | 0.0976–0.1018 | 0.0345–0.0367 | 142.8438–145.0430 |
| Fengari JS · Bun | 3/3 | 136.0234–142.3945 | 2.3859–2.7343 | 0.2597–0.2950 | 0.1046–0.1260 | 76.8398–107.2891 |
| Wasmoon WASM · Bun | 3/3 | 151.5938–156.2227 | 0.9350–0.9674 | 0.1965–0.2045 | 0.0347–0.0362 | 80.5938–85.5547 |

## Scope

Versions are Fengari 0.1.5 / Lua 5.3 and Wasmoon 1.16.0 / Lua 5.4, with the observed 32-bit versus 64-bit integer distinction recorded by the linked interpreter cohort. This ASCII callback corpus avoids overflow/encoding differences; it does not establish language or document-filter compatibility. Direct binding costs exclude SafeFS, actual document-tree marshaling, cancellation and enforced engine memory limits. Native Rust is not measured here.

The external sampled 4 GiB stop and 120-second cold/600-second repeated watchdogs are measurement controls, not application sandbox limits. Default engines and host runtimes remain unchanged. Maximum main-thread WASM capacity observed at phase markers is separate from kernel RSS and is not a process ceiling. Observed ranges are not confidence intervals or guaranteed limits.

[Every trial and status](lua-host-summary.json) · [Source/fixture hashes](lua-host-fixtures.json) · [Binding and runtime receipt](lua-host-run-receipt.json) · [Independent checks](lua-host-integrity.json).
