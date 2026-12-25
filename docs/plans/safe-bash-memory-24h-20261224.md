# Safe Bash memory and CPU audit: 24-hour extension

Window: 2026-12-24 16:36:17 UTC through 2026-12-25 16:36:17 UTC. Do not conclude before this deadline. Do not create another goal.

## Objective

Replace the initial broad screening report with a defensible decision report covering every Safe Bash runtime package and additional upstream WASM candidates. Rows represent capabilities/libraries; columns identify actual implementations and execution environments. Preserve the initial report as historical evidence.

## Required evidence

- Whole-process peak RSS, process CPU, initialization and operation timings, WASM memory size, JS heap/external memory, settled retained memory, and working-set changes. Separate startup, first operation, warm operation and teardown. Peak differences are not exact marginal allocations.
- Freeze published artifacts by integrity and clean source candidates by revision/build receipt. Native Rust and Rust/WASM must be identified separately; no TypeScript fallback in a Rust-only result.
- Equivalent inputs and checked outputs: text/structure assertions for documents; image dimensions and decoded pixel checks; audio sample rates/counts; archive round trips; query values. Record semantic differences and unsupported workloads rather than ranking invalid outputs.
- Small/medium/large cases, shuffled backend rounds, at least ten valid cold trials for decision cohorts, repeated warm trials, variability, sustained runs and concurrency where supported. All benchmark jobs are serialized; record host contention and coordinate via a local advisory benchmark lock where possible.
- Every source package gets an explicit coverage row. Import/help/payload-loading observations remain separate from useful-work measurements. Host-provided services cannot be assigned fabricated local engine costs.
- Investigate additional WASM implementations: image/codec alternatives, PDF engines, database engines, parsers/query engines, compression/archive libraries, OCR and language runtimes. Record version, provenance, maintenance, license, capabilities, runtime requirements, measured cost and relevance to existing packages. Benchmark actual engines before recommending inclusion.
- Repeat representative checks throughout the full window. No default/core registrations or production optimization changes are implied by this report request.

## Execution sequence

1. Reconstruct the baseline consumers, identify invalid comparisons, establish a validated phase-aware measurement harness and candidate inventory.
2. Measure equivalent workloads across existing TypeScript, native Rust, Rust/WASM and upstream WASM routes; expand API coverage beyond command/help/import screening.
3. Benchmark missing WASM alternatives with the same inputs and independent result checks.
4. Run larger inputs, concurrency, warm-cache and sustained memory diagnostics; investigate anomalies and distinguish bounded retention from unbounded growth.
5. Recheck results across time, reconcile coverage, produce the final matrix and concrete inclusion recommendations after the deadline. Verify report rendering/data, commit and push the report, and clean owned scratch.

## Follow-up priorities after the first complete cohorts

- Complete actual interpreter workloads for every optional Node, Ruby and Python library selection. Keep default-limit failures separate from explicitly raised-limit profiles.
- Cover every existing WASM command on Node and Bun, then extend the command matrix beyond the initial sixteen matched Rust/TypeScript workloads. Verify complete text, archive and query outputs and resulting filesystem changes; identify helper packages through their actual callers. Keep host-adapter measurements separate from remote service costs.
- Inspect document layout and page bounds as well as extracted text. Record output sizes and fidelity differences: a Rust compatibility converter and an upstream office engine are different implementations even when both accept the same command name.
- Compare cold calls, repeated calls, memory after session references are dropped, and separately labeled forced-GC diagnostics. Worker termination, reservation release and physical RSS returning to baseline are different observations.
- Qualify further candidates where they fill a real comparison gap: SVG rendering, archive extraction, syntax parsing, graph layout, font shaping and barcode decoding. Metadata or successful installation does not qualify an engine.
- Recheck representative original cohorts with the corrected native launcher, measure instrumentation overhead, add a third workload scale and broader input content, and repeat controlled cohorts across the remaining audit window.
- Observe actual worker-owned WASM memory separately from static declarations and process RSS. Qualify the observer against real growth, shared memories and lazy imports; preserve failed instrumentation attempts and exclude all diagnostic process costs from decision cells.
- Extend FFmpeg beyond the original audio task with independently decoded video at three resolutions. Use explicit common input flags, verify every frame's geometry, timestamps and pixels, and keep native CLI build/version differences and rejected flag spellings visible.
- Measure repeated 720p conversions separately from cold starts: twenty calls in each of three processes per published/upstream Node/Bun route, full output decoding after exit, and natural memory observations after command/input references are dropped. Do not treat individual calls as independent peak samples.

- Extend the SVG candidate beyond geometric drawings: use supplied fonts and multilingual text, clipping, gradients, masks and transformed paths at three canvas sizes. Compare matching resvg native/WASM versions on Node and Bun, inspect rendered output, and keep same-engine pixel agreement distinct from independent renderer parity.

- Investigate the observed transient `diff` peak with line-count scaling and an identical-input control. Keep predicted algorithm table bytes separate from measured process RSS, and preserve interpreter/compiler harness failures separately from engine results.

- Extend archive extraction beyond ZIP with identical payloads in 7z and TAR containers. Compare direct libarchive WASM with the existing bounded 7zip command and an explicitly hosted native libarchive reference. Validate every path and byte against the original manifest; do not infer RAR, encryption or archive-security coverage.

- Qualify a focused JPEG XL WASM codec with lossless RGBA fixtures and independently decoded pixels, at multiple sizes on Node and Bun. Keep hosted native codec costs separately labeled, record encoder settings and engine versions, and do not treat package-name absence as proof that no bundled engine supports the format.

- Qualify libxml2 WASM XPath against the existing XML command, frozen Rust routes and a native libxml2 reference on identical parsed/query workloads. The existing xmllint already bundles libxml2 for schema/XInclude; distinguish an alternate XPath API from an absent engine. Check full scalar results, parser errors, disposal and exact engine artifacts before assigning costs.

- Compare focused C/WASM and Rust/WASM XZ decoders with the existing command and native liblzma on identical CRC64 archives at three sizes and two compressibility levels. Keep known-size allocation mode separate, verify every decoded byte, and qualify concatenation, checksum errors, truncation and claimed memory limits independently of cost measurements.

- Qualify focused bzip2 WASM decoders against the existing command, a pure JavaScript decoder and native libbz2 on identical externally generated streams. Freeze artifact/source identities, check full decoded bytes at three sizes and two input types, and separately verify concatenated streams, CRC errors, truncation and destination-size behavior. Keep direct API costs and incomplete integrity work distinct from bounded command costs.

- Qualify real OpenPGP decryption through OpenPGP.js and Bouncy Castle Java/Java-WASM/.NET-WASM on identical externally generated, native-validated messages. Check every decoded byte against original plaintext, keep key generation and native interoperability validation outside measured work, and distinguish this capability from the existing non-OpenPGP compatibility format. Do not reuse published benchmark numbers or claim whole GnuPG CLI parity.

- Extend OpenPGP to fresh file reads, whole-message versus streaming JavaScript APIs and an actual standalone native Rust CLI. Keep authentication defaults unchanged, prove native process/agent boundaries, and separately qualify damaged-message output beyond any documented withholding threshold. Native CLI, Node integration and WASM deployment remain distinct.

- Extend the whole-buffer versus streaming OpenPGP comparison to arbitrary binary files with identical binary APIs and packet representation. Use independent native plaintext checks, preserve invalid UTF-8 bytes, and keep the new cohort separate from armored text/API costs.

- Extend the Lua allocation/sum comparison with identical Lua programs for sorting, pattern-based text transformations and coroutines at three sizes. Compare native C Lua, Fengari JavaScript and Wasmoon WASM on Node/Bun, validate every output byte and record version/integer-width differences. Keep direct API costs separate from Pandoc/SafeFS integration.

- Compare the existing Ruby WASI library workloads with native Ruby 4.0.0 and byte-identical bundled gem sources. Pin and verify the native source release/build, qualify full outputs, use adjacent shuffled native/WASM pairs, and keep native host files and process costs distinct from the SafeFS worker. Preserve the earlier guest-library cohorts.

- Qualify additional dataframe APIs with identical CSV group/count/sum work: pinned Arquero JavaScript and Pandas through native CPython and Pyodide. Compare the existing DuckDB command only on equivalent validated work; preserve direct API versus bounded worker/SafeFS integration costs and native/WASM dependency versions.

- Compare native Pandas default versus one BLAS thread without changing the baseline. Extend the identical dataframe task to 100 calls per process to test startup amortization and observed working-set growth under default GC, keeping direct APIs separate from DuckDB command lifecycle.

- Qualify Pyodide’s actual Rust/WASM Polars 1.33.1 against matching native Polars on the frozen dataframe CSV corpus. Keep host/interpreter and thread differences explicit, record pinned native and WASM artifacts, and compare only complete grouped outputs.

- Qualify the same dataframe work in actual Chromium after Node/Bun cohorts. Reuse the corrected owned browser sampler and explicitly separate sampled browser-tree PSS/RSS and CPU from kernel single-process peaks. Preserve workload output, host/browser boundaries, pinned artifacts and runtime requirements.

- Compare the supported asynchronous Pyodide package loader with the frozen manual wheel-loading path for Pandas and Polars on Node/Bun. Use the same verified wheels, CSV and complete results, with adjacent shuffled loader pairs and separate repeated processes. Treat loading policy and temporary compilation/copy costs as measured deployment choices; do not change earlier cohorts.

- Qualify observer overhead for Pandas/Polars loading controls on Node/Bun. Compare adjacent randomized runs with the observation module enabled versus disabled, keeping the driver, artifacts and complete work unchanged. Use external kernel peak/CPU counters in both modes and report these as diagnostic controls, not substitute primary measurements.

- Qualify matching Pyodide 314.0.8 release wheels after correcting the earlier dataframe host-version label: the frozen host was already 314.0.8 while the separate wheels came from 314.0.6. Preserve those measured artifacts and results; compare exact wheel builds on the same runtime and CSV tasks. Record package integrity enforcement separately for Node/Bun local reads and browser fetches.

## Ownership and persistence

Owned state/evidence: `out/safe-bash-memory-24h-20261224/state.json` and sibling files. Temporary files stay under this directory. Retain only useful final evidence/reproduction artifacts after completion.

The separate `safe-bash-performance-24h-20261224.md` plan, its schedule and its output directory belong to another thread. Do not modify them or inherit their issue-creation authorization. This audit has no issue-creation or subagent authorization. Do not send other threads or people messages without user authorization.

A continuation schedule is bound to this thread. On continuation, read this plan and state, inspect running work, resume the next substantive step, and persist results. At completion disable only this audit's schedule. Keep the goal active throughout the requested window.

- Measure repeated browser dataframe work with the matching Pyodide 314.0.8 release: twenty identical medium CSV operations in each of three fresh sessions per engine, followed by thirty seconds of natural idle after application references are dropped. Validate all outputs and preserve full sampled process traces. Report end-of-window PSS separately from peak PSS and module/runtime capacity; loaded module caches remain in the same page, and no forced GC or engine shutdown is implied.

- Measure combined use of the seven requested WASM packages in one Node/Bun process. Use each engine's frozen small workload, distinct SafeFS sessions and fully checked outputs; preserve each package's normal module/asset caches. Randomize operation order with matching Node/Bun pairs and observe actual whole-process peak/CPU. Do not add isolated package peaks or subtract them to claim marginal allocations. Keep cold combined use and repeated mixed sessions separate from the existing single-library cohorts.

- Qualify whether task order changes the combined seven-engine peak: compare LibreOffice first versus last, keeping the other six tasks in the same relative order, with adjacent randomized pairs on Node and Bun. Every call still uses its own original input and produces an independently checked output; this is an independent-task ordering experiment, not permission to reorder a dependent document pipeline.

- Repeat the combined seven-engine workload on the already qualified large fixture set. Preserve the small-input cohort, default engine options and 4 GiB audit stop. Use ten paired cold processes per host and three five-cycle process replicates per host, independently validating every large archive, document, PDF page/image and query result before assigning successful cost.

- Investigate the concrete Bun mixed-use stop: the third five-cycle process crossed the 4 GiB audit guard during its final LibreOffice call, after 34 completed tasks. Preserve that failed primary attempt. Validate completed artifacts separately and run adjacent observer-on/off repetitions of the exact order with a separately declared 6 GiB audit guard, while keeping engine options unchanged. Treat these as diagnostics, record all full outputs or further stops, and do not silently substitute them into the primary 4 GiB cohort.

- Measure optional inclusion choices directly: for each of ten shuffled task orders, run all seven small tasks and seven six-task subsets, omitting one library at a time, on Node and Bun. Keep the remaining tasks, inputs, engine settings and relative order unchanged; validate every included output and verify the omitted engine never executes. These are different capability sets, not equivalent-work replacement rankings. Report actual whole-process costs and paired ratios, without assigning peak differences to marginal library allocations. Preserve the original combined cohorts.

- Compare focused QR decoding through the already measured ZXing WASM reader and pinned jsQR JavaScript on the identical three-size RGBA corpus. Run adjacent shuffled Node/Bun/engine cold cohorts and repeated-use processes; independently check every decoded payload after exit. Keep QR-only JS support, package age, direct API boundaries and broader barcode capabilities explicit. Preserve the earlier single-engine ZXing cohort.

- Qualify QR rotation, inversion and blank-image handling separately from the fixed cost corpus. Transform the original pixels deterministically, preserve decoder defaults, validate complete payloads or absence of symbols, and record these as compatibility diagnostics rather than memory/CPU decision samples. This does not establish camera-image or non-QR support.

- Qualify focused HEIC decoding through libheif-js classic JavaScript and WASM builds using identical externally generated images at three sizes, Node/Bun, exact decoded pixels and explicit disposal. Compare native and existing ImageMagick routes only with matching validated work; preserve API/worker and codec-version differences. HEIF is already available through ImageMagick, so this is an alternate focused implementation, not a newly discovered format capability.

## Report visual review before delivery

- Use an owned browser-lab Chrome session, reuse its context/page and keep connection headers private. Inspect the actual standalone HTML on desktop and a 390px mobile viewport.
- In the candidate table, search for the new QR rows, inspect a real cell and confirm its original run keys, units and sample counts. In combined-use subsets, inspect the all-seven and omitted-LibreOffice rows and confirm that paired ratios are labeled as different capability sets.
- Check horizontal scrolling stays inside the table on mobile, labels remain readable, and no console page errors appear. Inspect screenshots yourself; save only useful images and a concise result receipt, then close only the owned session and delete private connection files.

- Check HEIC color-conversion compatibility separately from the frozen lossless RGB cost corpus: independently encode the original three-size RGBA source as quality-80 HEVC 4:2:0 YCbCr, retain native decoded references and original-source error statistics, and check every candidate output byte. Preserve any rounding/color differences explicitly; do not weaken the primary exact-pixel oracle or mix these exploratory costs into decision cells.

## Final delivery gates after 16:36:17 UTC

- Confirm the two remaining temporal checkpoints completed, inspect every declared HEIC cold/repeated attempt and preserve timeouts or wrong-output results. Recompute the final summaries without pooling cohorts.
- Reconcile the 230-package coverage ledger, 184 command rows, 736 measured implementation cells, optional guest libraries and all qualified candidate rows. Keep absent implementations, development helpers, caller-only evidence and partial-success cells explicit.
- Verify exact numeric JSON/CSV/HTML values, original kernel counters, all retained output checks, archive content and empty-consumer verifiers. Review the finished interactive report on desktop and mobile. Keep the original December 24 report unchanged.
- Curate only the requested report, linked supporting evidence and standalone verifiers into a new `docs/reports` directory. Preserve the exact bytes required by verification receipts. Check every internal link and verifier dependency, archive size, private-control exclusions and absence of runtime installs/caches.
- Commit only this plan and the new report directory; leave all other threads' staged or unstaged changes untouched. Push to main and verify the remote revision and relevant CI. Report local commit and verified remote delivery separately.
- Disable only this audit's continuation schedule after verified delivery, then mark the existing goal complete. Remove owned obsolete runtime installs, output duplicates and temporary consumers after required evidence is safely delivered.

- Check the unexpectedly large Node/Bun CPU difference for focused HEIC WASM on the largest lossless fixture. Run ten adjacent randomized observer-on/off pairs per host, preserving the driver, default engine, input and full output checks; only the observation-module import changes. Compare externally collected kernel CPU/RSS in both modes. Keep these controls separate from primary costs and do not subtract a universal observation overhead.

- Preserve the reproduced classic-JavaScript Node HEIC twenty-call stop at the 180-second audit deadline. Validate every completed output independently; exclude the launcher's fallback counters because the child kernel receipt is unavailable after forced termination. Run three separate identical twenty-call diagnostic processes with a declared 360-second audit deadline, unchanged engine/driver/input and complete pixel checks. Keep any completed diagnostic costs separate from the original failed cohort.

- Resolve the root-filesystem context gap for `ls`, `find` and `tree` using one identical isolated `/home/audit` directory on all five routes: published TypeScript/JavaScript on Node/Bun, frozen standalone native Rust, and frozen Rust/WASM on Node/Bun. Qualify 16/128/1024-file inputs and complete outputs before ten shuffled cold repetitions per qualified cell. Keep the original root-directory exclusions intact; this is a separately declared workload, not a relabeling of earlier costs. Require byte-exact `ls`/`tree` output and the complete duplicate-free path set for `find`, whose enumeration order is not specified.

- Preserve the complete raw-evidence stream while fitting repository file limits: qualify XZ/LZMA2 against the gzip snapshot by identical decompressed SHA256, keep gzip reader compatibility, and execute all delivered standalone verifiers with the final XZ archive. Switch the canonical format only after active cohort refreshes finish; do not remove raw samples or failed qualifications to reduce size. Recheck the final archive after the last temporal checkpoint.

- Extend the qualified 1,024-file filesystem workload to twenty calls in each of three fresh processes per command/route. Reuse the exact frozen driver, inputs and runtime, validate all 900 outputs independently, preserve failures, and distinguish whole-process peak/amortized CPU from first/later phase intervals. These repeated processes remain a separate cohort from the 450 cold trials; standalone native Rust still excludes a JavaScript integration host.

- Execute every delivered standalone verifier on the documented minimum Python 3.11 version, using only copied report inputs. A grammar-version argument on a newer interpreter is insufficient: actual execution exposed four newer f-string quote forms. Preserve the failure, correct only quote delimiters with identical parsed logic, then require all ten verifiers and the final full evidence closure to pass on Python 3.11.
