# HEIC decoding: native, classic JavaScript, WASM and ImageMagick

Every route decodes the same single-image HEVC 4:4:4 file to complete 8-bit RGBA pixels. The independently generated color/alpha/checker/noise corpus is lossless with RGB identity matrix coefficients: every native reference byte equals the original source, and every candidate output must equal both. These are controlled images, not a camera, HDR, metadata or multi-image test. The 21 engine/host/size qualifications all passed.

libheif-js 1.23.7 provides classic generated JavaScript (asm.js) and the public WASM bundle. The classic build is compiled C++, not a handwritten TypeScript decoder. The WASM bundle embeds its binary; those initialization costs remain included. Native Pillow-HEIF 1.9.0 uses libheif 1.23.7 and libde265 1.1.3 with its default four decoder threads. The same libheif release does not make the host, compiler, decoder build or thread settings identical.

The frozen ImageMagick command 0.0.38 also decodes every fixture correctly, so this is an alternative focused implementation of an already available capability. Its costs include SafeFS, disposable command execution and resource admission. The focused and native APIs omit that integration. Do not subtract their peaks to assign an exact wrapper allocation.

Cold cells show **whole-process kernel peak RSS range in MiB / median user-plus-system CPU seconds (successful/attempted)**. Each complete cell has ten fresh processes. Input, host startup, initialization, output writing and observation are included. Qualification checks of every output byte run after exit.

| Image | Native libheif · Python | Classic JS · Node | Classic JS · Bun | WASM · Node | WASM · Bun | ImageMagick command · Node | ImageMagick command · Bun |
|---|---:|---:|---:|---:|---:|---:|---:|
| 64×64 | 26.7–26.9 / 0.0437 (10/10) | 82.9–84.7 / 0.2071 (10/10) | 118.1–122.7 / 0.2758 (10/10) | 84.7–86.0 / 0.0937 (10/10) | 85.8–89.7 / 0.1105 (10/10) | 189.9–195.0 / 0.4038 (10/10) | 244.5–259.0 / 0.4787 (10/10) |
| 512×384 | 29.8–30.1 / 0.0645 (10/10) | 105.5–113.8 / 0.5813 (10/10) | 147.2–156.2 / 0.6840 (10/10) | 97.3–100.7 / 0.2345 (10/10) | 111.6–117.4 / 0.2228 (10/10) | 223.4–227.7 / 0.5611 (10/10) | 320.8–340.9 / 0.7077 (10/10) |
| 1536×1024 | 54.6–54.8 / 0.2076 (10/10) | 187.6–195.2 / 11.5825 (10/10) | 210.4–223.2 / 7.3922 (10/10) | 123.2–134.0 / 5.0322 (10/10) | 133.3–146.8 / 0.5735 (10/10) | 281.7–301.5 / 1.3848 (10/10) | 358.7–430.1 / 1.8256 (10/10) |

For the largest cold image, focused WASM on Node uses less peak memory (123.2–134.0 MiB) than the ImageMagick command (281.7–301.5 MiB), but more CPU (5.0322 versus 1.3848 seconds). On Bun, focused WASM has both lower peak memory (133.3–146.8 versus 358.7–430.1 MiB) and lower CPU (0.5735 versus 1.8256 seconds) on this corpus. This supports evaluating a focused decoder for HEIC-only use, while retaining the measured host and lifecycle distinctions. It does not include a future bounded command integration or establish a best runtime for the other packages.

## Twenty decodes per process

Three independent repeated processes per cell are planned. Each retains the same compressed input through twenty calls, releases output references between calls and validates every result after exit. Focused image handles are freed each call; the decoder context is explicitly released through the exported low-level binding at completion. The library has no documented high-level decoder destructor. ImageMagick executes its registered cleanup for each call, and all admission reservations must return to zero.

The module caches remain loaded; no forced GC occurs. Final RSS is sampled after two seconds of natural idle following reference release. Later-call CPU is a median within each process over calls 2–20, then reported as a range across processes. Calls are not independent peak-memory samples. A dash means there is no successful process measurement; failed attempts remain listed separately.

| Route / size | Successful / attempted processes | Peak RSS range · MiB | Total CPU range · s | First-call CPU range · s | Later-call median CPU range · s | Final idle RSS range · MiB |
|---|---:|---:|---:|---:|---:|---:|
| Native libheif · Python / small | 3/3 | 26.5–26.8 | 0.0701–0.0717 | 0.00104–0.00107 | 0.00094–0.00097 | 26.3–26.6 |
| Native libheif · Python / medium | 3/3 | 29.8–30.0 | 0.4604–0.4621 | 0.02041–0.02108 | 0.01995–0.02013 | 27.9–28.0 |
| Native libheif · Python / large | 3/3 | 55.6–56.1 | 3.1615–3.2313 | 0.15528–0.15947 | 0.15103–0.15405 | 26.9–27.4 |
| Classic JS · Node / small | 3/3 | 101.5–107.4 | 0.4053–0.4259 | 0.06751–0.07189 | 0.00475–0.00535 | 101.5–103.8 |
| Classic JS · Node / medium | 3/3 | 127.2–130.5 | 4.8783–4.9178 | 0.43135–0.45612 | 0.21850–0.21971 | 127.2–130.5 |
| Classic JS · Node / large | 0/3 | — | — | — | — | — |
| Classic JS · Bun / small | 3/3 | 146.2–153.9 | 0.6362–0.6756 | 0.12984–0.14333 | 0.00710–0.00817 | 139.8–143.2 |
| Classic JS · Bun / medium | 3/3 | 166.5–170.2 | 3.7848–3.8633 | 0.53540–0.55572 | 0.14353–0.14814 | 153.2–155.8 |
| Classic JS · Bun / large | 3/3 | 213.8–215.9 | 133.2293–134.5392 | 7.26434–7.37521 | 6.59864–6.66939 | 181.0–183.3 |
| WASM · Node / small | 3/3 | 91.2–92.4 | 0.1814–0.1899 | 0.01629–0.01710 | 0.00133–0.00137 | 86.2–88.0 |
| WASM · Node / medium | 3/3 | 108.2–113.7 | 2.1019–2.1652 | 0.16061–0.16510 | 0.09590–0.09890 | 108.1–113.7 |
| WASM · Node / large | 3/3 | 158.2–176.1 | 99.5799–100.1141 | 4.95205–4.99822 | 4.93973–4.98811 | 158.2–175.3 |
| WASM · Bun / small | 3/3 | 87.0–87.8 | 0.1984–0.2162 | 0.01581–0.01809 | 0.00189–0.00192 | 77.0–78.1 |
| WASM · Bun / medium | 3/3 | 112.5–114.0 | 0.7348–0.7469 | 0.09786–0.10864 | 0.02396–0.02448 | 90.6–99.4 |
| WASM · Bun / large | 3/3 | 152.8–164.9 | 7.2412–7.4301 | 0.48915–0.50616 | 0.34165–0.34570 | 115.0–150.9 |
| ImageMagick command · Node / small | 3/3 | 189.7–228.6 | 1.7040–1.7768 | 0.23634–0.24934 | 0.06579–0.07049 | 166.4–205.3 |
| ImageMagick command · Node / medium | 3/3 | 234.3–255.3 | 4.0579–4.2909 | 0.42600–0.47501 | 0.17583–0.18771 | 202.5–225.4 |
| ImageMagick command · Node / large | 3/3 | 364.1–412.3 | 19.5325–19.7821 | 1.19629–1.25652 | 0.93938–0.94544 | 293.4–341.1 |
| ImageMagick command · Bun / small | 3/3 | 282.5–297.9 | 2.2811–2.3564 | 0.39110–0.40926 | 0.08367–0.08725 | 218.7–226.8 |
| ImageMagick command · Bun / medium | 3/3 | 359.3–372.8 | 5.1789–5.5494 | 0.62574–0.72420 | 0.20800–0.21462 | 237.6–257.1 |
| ImageMagick command · Bun / large | 3/3 | 530.2–552.2 | 26.6898–28.1335 | 1.69222–1.70970 | 1.26383–1.31366 | 207.9–248.3 |

Pre-call setup and individual operation CPU intervals are retained in the full JSON. That JSON also retains engine-ready RSS, available main-thread JS heap/external memory and the largest observed focused-WASM linear capacity. These phase observations are not kernel peaks or exact marginal allocations; unmeasured native/worker memory components are null, not zero. ImageMagick loads its engine lazily during the first command, whereas focused library initialization occurs before the first decode. Those phase intervals are not identical engine-initialization boundaries; whole-process totals include both.

[Full costs and failure keys](heif-summary.json) · [Exact drivers, runtime closure and methodology](heif-run-receipt.json) · [Native/WASM package artifacts and licenses](heif-install-receipt.json) · [Fixture source and native codec settings](heif-fixtures.json) · [Exploratory exact-pixel qualification](heif-pilot-results.json) · [Rendered reference fixture](heif-fixtures/medium.png).

Excluded repeated failure: heif-repeat20-01-node-classic-large

Excluded repeated failure: heif-repeat20-02-node-classic-large

Excluded repeated failure: heif-repeat20-03-node-classic-large

The [standalone HEIC evidence verifier](verify-heif-portable.py) recomputes reported costs, phase intervals and complete decoded-output hashes using only the distributed report JSON and raw archive. Run `python3 -I verify-heif-portable.py .` from the report directory. It requires no installed image engine or original run folders; it checks recorded qualification evidence and does not reexecute the decoders.

The separate [lossy YCbCr 4:2:0 compatibility check](HEIF-YUV420-CURRENT.md) executes 21/21 cases; 3 exactly match the native reference. Full RGB and alpha differences remain explicit and these diagnostic costs are excluded. Exact lossless RGB agreement above must not be generalized to every HEIC encoding.

The separate [observer-on/off controls](HEIF-OBSERVER-CURRENT.md) check the large-workload Node/Bun CPU difference with 40/40 validated cold processes. External kernel counters remain enabled in both modes. These diagnostic costs are not substituted into the primary cells or subtracted as a universal correction.

The original classic-JavaScript Node twenty-call workload hit its 180-second audit deadline. Separate [360-second-deadline completion diagnostics](HEIF-EXTENDED-CURRENT.md) contain 3/3 complete processes with unchanged engine/input/driver. These do not replace or qualify the failed primary attempts; fallback launcher counters from forced stops are not engine cost measurements.

[Latest full-archive empty-consumer verification](heif-full-portable-integrity.json) records the exact snapshot hashes and independent process count.
