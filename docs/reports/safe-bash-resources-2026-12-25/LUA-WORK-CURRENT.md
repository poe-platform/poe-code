# Lua interpreters: sorting, text transformations and coroutines

The original candidate study measured table allocation and summation. This separate cohort uses identical Lua source across three implementations and checks every output byte against independent Python results. Source creates deterministic input, executes the actual standard-library operations and constructs the complete returned string. No help/import screening is treated as useful work.

Each cell is **kernel whole-process peak RSS min–max MiB / median user + system CPU seconds (valid/attempted fresh processes)**. Startup, source-file read, engine initialization/compilation, program work and output-file writing are included. Cold means a new process, not an empty OS page cache. Ten successful samples are required for a complete cell; fewer remain provisional.

Native C Lua 5.4.6 uses the unchanged Ubuntu Noble 5.4.6-3build2 standalone CLI, without a Node host or integration bridge. Fengari 0.1.5 implements Lua 5.3 in JavaScript. Wasmoon 1.16.0 embeds Lua 5.4 in WASM. Actual version/integer observations are retained per qualification and trial: Fengari maxinteger is 2,147,483,647; Wasmoon/native is 9,223,372,036,854,775,807. These are different language implementations, not complete interchangeable APIs. Aggregate arithmetic starts with 0.0 and all arithmetic stays within exact floating-point range; no integer-overflow parity is inferred. Thus the observed integer widths are 32 bits for Fengari and 64 bits for Wasmoon/native.

## Numeric sorting

Generate deterministic integers, table.sort, format and return every sorted value.

| Route | 1,024 records | 16,384 records | 65,536 records |
|---|---:|---:|---:|
| Native C Lua 5.4.6 CLI | 2.8–2.9 / 0.0011 (10/10) | 4.2–4.3 / 0.0065 (10/10) | 9.5–9.6 / 0.0257 (10/10) |
| Fengari JS · Node | 79.7–85.4 / 0.1049 (10/10) | 100.2–103.9 / 0.2743 (10/10) | 190.2–194.9 / 0.6126 (10/10) |
| Wasmoon WASM · Node | 69.8–71.4 / 0.0596 (10/10) | 71.1–74.7 / 0.0824 (10/10) | 74.0–80.3 / 0.1191 (10/10) |
| Fengari JS · Bun | 56.1–57.1 / 0.0905 (10/10) | 92.0–95.9 / 0.3110 (10/10) | 162.0–177.8 / 0.6761 (10/10) |
| Wasmoon WASM · Bun | 52.4–53.4 / 0.0517 (10/10) | 83.2–86.7 / 0.1255 (10/10) | 91.8–113.2 / 0.1944 (10/10) |

## Pattern matching and transformation

Generate user/value/group records; gmatch captures and aggregates every group; gsub callback uppercases every user prefix; return all transformed rows and seven independently checked totals.

| Route | 1,024 records | 16,384 records | 65,536 records |
|---|---:|---:|---:|
| Native C Lua 5.4.6 CLI | 3.0–3.2 / 0.0018 (10/10) | 5.7–5.8 / 0.0141 (10/10) | 16.0–16.0 / 0.0569 (10/10) |
| Fengari JS · Node | 84.0–88.0 / 0.1340 (10/10) | 121.9–131.6 / 0.4243 (10/10) | 227.5–244.4 / 1.1756 (10/10) |
| Wasmoon WASM · Node | 69.6–72.0 / 0.0673 (10/10) | 72.3–78.0 / 0.1052 (10/10) | 88.7–94.3 / 0.1803 (10/10) |
| Fengari JS · Bun | 64.3–65.3 / 0.1210 (10/10) | 130.8–135.0 / 0.6084 (10/10) | 241.3–265.5 / 1.2851 (10/10) |
| Wasmoon WASM · Bun | 59.1–60.5 / 0.0720 (10/10) | 88.4–93.2 / 0.1544 (10/10) | 98.3–108.7 / 0.2661 (10/10) |

## Coroutine scheduling

Eight Lua coroutines yield in round-robin order; each produces every assigned record and a final total. Check all output rows, eight totals and dead coroutine state.

| Route | 1,024 records | 16,384 records | 65,536 records |
|---|---:|---:|---:|
| Native C Lua 5.4.6 CLI | 2.8–2.9 / 0.0012 (10/10) | 4.6–4.6 / 0.0070 (10/10) | 10.4–10.4 / 0.0258 (10/10) |
| Fengari JS · Node | 74.3–78.5 / 0.0868 (10/10) | 100.1–104.2 / 0.3238 (10/10) | 191.2–197.9 / 0.7728 (10/10) |
| Wasmoon WASM · Node | 70.1–71.8 / 0.0648 (10/10) | 72.3–77.4 / 0.1083 (10/10) | 79.8–85.1 / 0.1976 (10/10) |
| Fengari JS · Bun | 62.5–63.5 / 0.1065 (10/10) | 96.9–99.7 / 0.3854 (10/10) | 163.0–169.4 / 0.8448 (10/10) |
| Wasmoon WASM · Bun | 55.4–56.6 / 0.0582 (10/10) | 98.1–105.7 / 0.1775 (10/10) | 122.5–135.8 / 0.5995 (10/10) |

## Twenty repeated medium programs

Each row has up to three independent processes, each running twenty complete medium programs in one engine. Source text is retained, but compilation/evaluation and output writing occur every time. Locals leave scope and default interpreter/host garbage collectors run; no forced GC. Native exits after the twentieth file; its inner operation and idle memory are not instrumented, so those cells are blank. JS closes the interpreter and samples memory after about 250 ms idle. These are process-level repeated workloads, not twenty independent cold samples.

| Task / route | Processes | Peak RSS MiB | Total CPU s | First operation CPU s | Later median CPU s | Final RSS MiB |
|---|---:|---:|---:|---:|---:|---:|
| sort / Native C Lua 5.4.6 CLI | 3/3 | 5.9375–5.9492 | 0.1000–0.1061 | — | — | — |
| sort / Fengari JS · Node | 3/3 | 210.0234–285.5469 | 2.2187–2.3056 | 0.2275–0.2344 | 0.0970–0.0996 | 208.4727–285.5469 |
| sort / Wasmoon WASM · Node | 3/3 | 75.5781–78.0273 | 0.2404–0.2873 | 0.0383–0.0472 | 0.0079–0.0089 | 75.4531–78.0273 |
| sort / Fengari JS · Bun | 3/3 | 141.2148–158.3281 | 1.8354–1.9438 | 0.2227–0.2581 | 0.0808–0.0830 | 77.4805–108.1758 |
| sort / Wasmoon WASM · Bun | 3/3 | 89.4805–105.6055 | 0.2819–0.3200 | 0.0674–0.0708 | 0.0075–0.0076 | 75.9180–90.1016 |
| patterns / Native C Lua 5.4.6 CLI | 3/3 | 9.1133–9.1523 | 0.2340–0.2365 | — | — | — |
| patterns / Fengari JS · Node | 3/3 | 207.1836–212.9258 | 5.9816–6.2432 | 0.3544–0.4439 | 0.2768–0.2879 | 196.9883–203.2852 |
| patterns / Wasmoon WASM · Node | 3/3 | 93.2578–100.5273 | 0.4697–0.4869 | 0.0638–0.0648 | 0.0181–0.0188 | 91.7578–97.9805 |
| patterns / Fengari JS · Bun | 3/3 | 154.3906–160.8828 | 4.4374–4.5681 | 0.5303–0.5692 | 0.1952–0.2028 | 99.1641–116.1562 |
| patterns / Wasmoon WASM · Bun | 3/3 | 99.9141–113.6680 | 0.5087–0.5457 | 0.1077–0.1118 | 0.0164–0.0179 | 85.0664–89.0000 |
| coroutines / Native C Lua 5.4.6 CLI | 3/3 | 6.5586–6.6094 | 0.0959–0.0960 | — | — | — |
| coroutines / Fengari JS · Node | 3/3 | 206.7891–308.2969 | 3.3090–3.7900 | 0.2583–0.3031 | 0.1386–0.1642 | 199.2578–289.7734 |
| coroutines / Wasmoon WASM · Node | 3/3 | 86.0273–91.2305 | 0.5976–0.6299 | 0.0669–0.0719 | 0.0244–0.0256 | 86.0273–91.2305 |
| coroutines / Fengari JS · Bun | 3/3 | 135.1836–164.8008 | 3.1066–3.4298 | 0.3605–0.3943 | 0.1389–0.1517 | 82.0664–93.9102 |
| coroutines / Wasmoon WASM · Bun | 3/3 | 144.1797–162.1641 | 2.6088–2.6343 | 0.1358–0.1391 | 0.1262–0.1276 | 144.1641–144.5195 |

## Interpretation and deployment boundaries

The Lua programs use only shared behavior for these tasks. Full language/library parity, bytecode exchange, native extensions, arbitrary Unicode/invalid UTF-8 strings, host-function calls and error/cancellation behavior need separate qualification. The patterns task calls a Lua callback, not a JavaScript host callback. A future document-filter integration has additional object conversion and callback costs not represented here. Separate [application host-call costs](LUA-HOST-CURRENT.md) and [coroutine import counters](LUA-IMPORTS-CURRENT.md) distinguish explicit JavaScript callbacks from compiled runtime helpers. The counter diagnostic supplies no performance values.

Fengari is already used by the frozen Pandoc compatibility implementation. Wasmoon is an alternative engine candidate, not a measured replacement inside that command. This study makes no production or core registration changes. Native C costs exclude JavaScript hosting and do not measure the separate Rust compatibility evaluator. These direct API measurements omit SafeFS and the document-command wrapper.

The source generator and all scripts, exact npm artifacts plus installed dependency files, runtime binaries and native libraries are pinned. Maximum observed main-thread WASM capacity in JSON is a marker observation, not physical RSS or a process ceiling. External sampled 4 GiB and 120-second cold/600-second repeated watchdogs are not integrated engine admission or cancellation. Shared-host pressure is recorded per process; no correction factor or universal deployment cap is inferred.

[All cells and exact trials](lua-work-summary.json) · [Fixture programs and independent expected hashes](lua-work-fixtures.json) · [Frozen source/artifact receipt](lua-work-run-receipt.json) · [Native executable](lua-native-install-receipt.json) · [Independent checks](lua-work-integrity.json). The original allocation/sum cohort remains in [the candidate overview](CANDIDATES-CURRENT.md) and is not pooled with this work.
