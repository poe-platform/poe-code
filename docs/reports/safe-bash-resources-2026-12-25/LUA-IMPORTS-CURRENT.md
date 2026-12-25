# Lua coroutine boundary diagnostic

The uninstrumented repeated medium-coroutine cohort has later-operation CPU of 0.0244–0.0256 seconds on Node versus 0.1262–0.1276 seconds on Bun. This diagnostic investigates executed boundaries without assigning new performance costs.

The exact Wasmoon WASM/glue files from the cost cohort are unchanged. Only two imported JavaScript functions are wrapped with counters; each original function still executes and throws normally. Each host runs three copies of the same sort, pattern and 16,384-yield coroutine programs. All 18 complete outputs match the independent expected bytes.

| Host / program | Runs | JS longjmp import calls per run | JS invoke helper calls per run |
|---|---:|---|---|
| node / sort | 3 | 0, 0, 0 | 2, 2, 4 |
| node / patterns | 3 | 0, 0, 0 | 4, 3, 5 |
| node / coroutines | 3 | 16384, 16384, 16384 | 16395, 16394, 16394 |
| bun / sort | 3 | 0, 0, 0 | 2, 2, 4 |
| bun / patterns | 3 | 0, 0, 0 | 4, 3, 5 |
| bun / coroutines | 3 | 16384, 16384, 16384 | 16395, 16394, 16394 |

The coroutine program executes `env._emscripten_throw_longjmp` exactly once per yield on both runtimes. The actual glue implements that import by throwing `Infinity`; the selected invoke helper handles calls across this boundary. The sort and pattern programs execute zero longjmp imports. Other setup/finalizer invoke calls remain visible rather than being silently subtracted. These are selected import counts, not all JS/WASM transitions.

This proves that application code with no JavaScript callback can still cross into JavaScript runtime helpers while using this WASM build. It does **not** isolate the CPU cost of throwing, explain the entire Node/Bun gap, or predict another compiler/build. All instrumented executions are excluded from RSS/CPU cost tables. Native Lua, language differences and real application host callbacks keep their separate comparisons.

[Original uninstrumented costs](LUA-WORK-CURRENT.md) · [Application host callbacks](LUA-HOST-CURRENT.md) · [Diagnostic source and artifact hashes](lua-import-diagnostic-receipt.json) · [Node counters](lua-import-diagnostic-node.json) · [Bun counters](lua-import-diagnostic-bun.json) · [Independent checks](lua-import-integrity.json).
