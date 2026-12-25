# Startup and first execution — interim

CPU seconds are processor time. Execution elapsed seconds are separate and include shared-host scheduling effects. The first execution of a command can compile/start its worker; it is not pure conversion time. Pre-execution includes runtime startup, input setup, module imports and command factory work. Post-execution includes validation, output writes and cleanup.

| Workload / route | Pre-execute CPU median | First-execute CPU median | Post-execute CPU median | Whole-process CPU median | First-execute elapsed median |
|---|---:|---:|---:|---:|---:|
| sort / Native Rust · direct output | 10 ms counter; omitted | 10 ms counter; omitted | 10 ms counter; omitted | 0.0033 s | 0.0008 s |
| sort / Published JS/TS · Bun | 0.0647 s | 0.0320 s | 0.0222 s | 0.1201 s | 0.0207 s |
| sort / Published JS/TS · Node | 0.1186 s | 0.0476 s | 0.0257 s | 0.1877 s | 0.0160 s |
| sort / Rust/WASM · Node | 0.2510 s | 0.0324 s | 0.0349 s | 0.3186 s | 0.0256 s |
| jq / Native Rust · direct output | 10 ms counter; omitted | 10 ms counter; omitted | 10 ms counter; omitted | 0.0042 s | 0.0017 s |
| jq / Published JS/TS · Bun | 0.0714 s | 0.0531 s | 0.0481 s | 0.1719 s | 0.0244 s |
| jq / Published JS/TS · Node | 0.1341 s | 0.0414 s | 0.0635 s | 0.2471 s | 0.0183 s |
| jq / Rust/WASM · Node | 0.2531 s | 0.0597 s | 0.0222 s | 0.3387 s | 0.0327 s |
| jq / Upstream WASM · Bun | 0.0580 s | 0.0933 s | 0.0184 s | 0.1703 s | 0.0523 s |
| jq / Upstream WASM · Node | 0.0977 s | 0.0952 s | 0.0279 s | 0.2222 s | 0.0517 s |
| csvkit / Native Rust · direct output | 10 ms counter; omitted | 10 ms counter; omitted | 10 ms counter; omitted | 0.0140 s | 0.0116 s |
| csvkit / Published JS/TS · Bun | 0.2182 s | 2.4774 s | 0.0320 s | 2.7279 s | 1.9318 s |
| csvkit / Published JS/TS · Node | 0.2872 s | 3.5933 s | 0.0211 s | 3.8927 s | 2.5706 s |
| csvkit / Rust/WASM · Node | 0.2538 s | 0.0927 s | 0.0207 s | 0.3605 s | 0.0473 s |
| libvips / Upstream WASM · Bun | 0.1033 s | 0.4874 s | 0.0319 s | 0.6208 s | 0.1537 s |
| libvips / Upstream WASM · Node | 0.1625 s | 0.3364 s | 0.0211 s | 0.5188 s | 0.1490 s |
| ffmpeg / Native Rust · direct output | 10 ms counter; omitted | 10 ms counter; omitted | 10 ms counter; omitted | 0.0043 s | 0.0019 s |
| ffmpeg / Published JS/TS · Bun | 0.3279 s | 0.2711 s | 0.0466 s | 0.6446 s | 0.2324 s |
| ffmpeg / Published JS/TS · Node | 1.0707 s | 0.1294 s | 0.0304 s | 1.2275 s | 0.0842 s |
| ffmpeg / Rust/WASM · Node | 0.2526 s | 0.0567 s | 0.0364 s | 0.3500 s | 0.0445 s |
| ffmpeg / Upstream WASM · Bun | 0.0588 s | 0.5154 s | 0.0305 s | 0.6052 s | 0.1481 s |
| ffmpeg / Upstream WASM · Node | 0.0949 s | 0.4021 s | 0.1650 s | 0.6617 s | 0.1402 s |
| pandoc / Native Rust · direct output | 10 ms counter; omitted | 10 ms counter; omitted | 10 ms counter; omitted | 0.0272 s | 0.0240 s |
| pandoc / Published JS/TS · Bun | 0.1801 s | 0.8255 s | 0.0234 s | 1.0288 s | 2.3588 s |
| pandoc / Published JS/TS · Node | 0.2340 s | 0.8997 s | 0.0281 s | 1.1552 s | 2.5099 s |
| pandoc / Rust/WASM · Node | 0.2522 s | 0.2246 s | 0.0212 s | 0.4954 s | 0.0761 s |
| pandoc / Upstream WASM · Bun | 0.0810 s | 2.3005 s | 0.0628 s | 2.4426 s | 0.7939 s |
| pandoc / Upstream WASM · Node | 0.1326 s | 1.4557 s | 0.0761 s | 1.6630 s | 0.9317 s |
| typst / Upstream WASM · Bun | 0.0820 s | 0.8194 s | 0.0319 s | 0.9349 s | 0.2502 s |
| typst / Upstream WASM · Node | 0.1274 s | 0.5410 s | 0.0428 s | 0.7144 s | 0.1912 s |
| duckdb / Upstream WASM · Bun | 0.0826 s | 2.0526 s | 0.0470 s | 2.1817 s | 1.2711 s |
| duckdb / Upstream WASM · Node | 0.1292 s | 1.4761 s | 0.0457 s | 1.6515 s | 1.0236 s |
| soffice / Native Rust · direct output | 10 ms counter; omitted | 10 ms counter; omitted | 10 ms counter; omitted | 0.0041 s | 0.0015 s |
| soffice / Published JS/TS · Bun | 0.5816 s | 2.6469 s | 0.0942 s | 3.3018 s | 1.6251 s |
| soffice / Published JS/TS · Node | 0.9692 s | 1.8444 s | 0.0456 s | 2.8358 s | 1.4847 s |
| soffice / Rust/WASM · Node | 0.2525 s | 0.0562 s | 0.0181 s | 0.3287 s | 0.0336 s |
| soffice / Upstream WASM · Bun | 0.0828 s | 4.4568 s | 0.1138 s | 4.6286 s | 1.3656 s |
| soffice / Upstream WASM · Node | 0.1274 s | 2.9792 s | 0.8285 s | 3.9301 s | 1.3880 s |

Bun events and the Linux RSS sampler use different clock origins in this environment. Bun per-phase RSS sampling is excluded; whole-process kernel peaks, CPU totals and process-local elapsed durations remain valid. See phase-clock-validation.json.

Native total CPU remains precisely measured; only its coarse per-phase split is omitted. The phase medians need not sum exactly to the median total because each is computed independently. All available phase rows, ranges and run keys are in phases-current.json. Repeated-call execution timings are reported separately in RETENTION-CURRENT.md.

Supporting evidence: [phase-clock-validation.json](phase-clock-validation.json) · [phases-current.json](phases-current.json).
