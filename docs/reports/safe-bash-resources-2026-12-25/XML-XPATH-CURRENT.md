# Same XML parsing and XPath work — interim

Every route parses the same UTF-8 XML with 1,000, 10,000 or 100,000 items and evaluates the same scalar XPath: count and sum items selected by an attribute predicate, then return the first and last labels. Fixtures contain escaped Unicode labels and CDATA. ElementTree independently verifies document structure, and expected values are computed from item indices; full output and its hash are checked after the measured process exits. This qualifies the specific expression and parser input, not general XPath or schema conformance.

Cells show **kernel whole-process peak RSS range in MiB / median process CPU seconds (successful trials / attempts)**. Ten cold processes are planned per passing qualification. Smaller samples remain provisional; cold means a fresh process, not a cleared OS cache. CPU includes startup, loading, input preparation, parsing/querying, disposal and output writing. No import/help samples appear here.

| Implementation / host | 1,000 items | 10,000 items | 100,000 items |
|---|---:|---:|---:|
| Native libxml2 · CPython/ctypes | 18.8–19.4 / 0.0341 (10/10) | 36.1–36.7 / 0.0598 (10/10) | 209.1–209.4 / 0.4015 (10/10) |
| libxml2 WASM · Node | 74.2–76.2 / 0.0905 (10/10) | 81.4–85.5 / 0.1350 (10/10) | 176.4–179.9 / 0.3417 (10/10) |
| libxml2 WASM · Bun | 78.8–83.9 / 0.1254 (10/10) | 95.1–112.9 / 0.2050 (10/10) | 182.6–188.3 / 0.4161 (10/10) |
| Published xmllint · Node | 162.9–174.3 / 0.4238 (10/10) | 307.6–342.0 / 10.9681 (10/10) | 743.4–810.4 / 96.1470 (9/10) provisional |
| Published xmllint · Bun | 124.9–148.5 / 0.4530 (10/10) | 307.8–342.4 / 12.5167 (10/10) | 1160.8–1532.9 / 99.1396 (4/10) provisional |
| Rust compatibility shell · standalone native | 16.7–21.0 / 0.0073 (10/10) | 41.5–46.3 / 0.0550 (10/10) | 292.3–297.7 / 0.5236 (10/10) |
| Rust compatibility shell · WASM/Node | 219.6–222.2 / 0.3407 (10/10) | 222.7–253.9 / 0.4073 (10/10) | 367.6–439.1 / 0.8197 (10/10) |
| Rust compatibility shell · WASM/Bun | 358.3–397.8 / 0.5848 (10/10) | 354.3–418.0 / 0.6756 (10/10) | 448.1–476.8 / 1.2968 (10/10) |

Native libxml2 is system version 2.9.14 accessed through CPython/ctypes, including that host. The direct libxml2-wasm candidate is package 0.7.2; its tagged recipe declares libxml2 2.15.1. The npm binary has not been reproduced from that recipe. Existing xmllint 0.0.32 already embeds libxml2 2.13.8 for schema/XInclude but uses its existing JavaScript XPath path for this query. This candidate adds an alternative XPath API, not an entirely missing libxml2 engine. Exact module, shared library, runtime and source hashes are linked below.

The published and Rust/WASM command routes copy inputs into SafeFS. Direct libxml2 API routes omit a future bounded worker/SafeFS integration. Native Rust is a standalone frozen compatibility shell, without a JavaScript host or bridge; both Rust routes disable TypeScript fallback. These boundaries and version differences prevent attributing every cost difference to implementation language.

All successful calls reparse, evaluate and dispose the document. Direct WASM uses the string XPath API and releases successful expressions; it does not cache a compiled query. An audit process limit of 180 seconds for cold work and 600 seconds for repeated work, plus a sampled 4 GiB stop, bounds this investigation. Command routes additionally request a 90-second limit; configured limits are not proof of effective interruption.

Failed qualification and cohort observations below are excluded from successful costs. Sampled RSS is a lower bound, not a complete task peak.

| Failed run key | Exit | Reason | Observed wall s | Maximum sampled RSS MiB |
|---|---:|---|---:|---:|
| xml-xpath-cold-05-node-published-large | 1 | Process failure; inspect raw evidence | 90.223 | 825.6 |
| xml-xpath-cold-03-bun-published-large | 1 | Requested command timeout signal | 90.177 | 1131.2 |
| xml-xpath-cold-04-bun-published-large | 1 | Requested command timeout signal | 90.148 | 1496.3 |
| xml-xpath-cold-05-bun-published-large | 1 | Requested command timeout signal | 90.184 | 1136.1 |
| xml-xpath-cold-07-bun-published-large | 1 | Requested command timeout signal | 90.157 | 1739.6 |
| xml-xpath-cold-08-bun-published-large | 1 | Requested command timeout signal | 90.176 | 1309.9 |
| xml-xpath-cold-09-bun-published-large | 1 | Requested command timeout signal | 90.157 | 1376.9 |

Repeated-use processes each perform twenty medium calls. Three independent processes per qualified route are planned; no per-call peaks are fabricated from a process high-water mark. Most drivers observe RSS about 250 ms after disposal with module/input references retained. The unchanged native Rust driver idles 250 ms after every call and records immediate disposal at the end; its final observation and coarse CPU markers are not equivalent to the other drivers. No forced GC is used.

| Implementation / host | Processes | Whole-process peak range MiB | Total CPU range s | First-call CPU range s | Later-call median CPU range s | Final RSS range MiB |
|---|---:|---:|---:|---:|---:|---:|
| Native libxml2 · CPython/ctypes | 3/3 | 38.5703–38.8594 | 0.3435–0.5128 | 0.0222–0.0271 | 0.0138–0.0225 | 38.8516–38.9023 |
| libxml2 WASM · Node | 3/3 | 81.9688–84.2656 | 0.3992–0.4353 | 0.0785–0.0822 | 0.0140–0.0157 | 81.9688–84.2656 |
| libxml2 WASM · Bun | 3/3 | 97.2500–103.6250 | 0.4535–0.4975 | 0.1301–0.1509 | 0.0130–0.0144 | 83.8594–89.6328 |
| Published xmllint · Node | 3/3 | 424.4961–468.9805 | 189.5147–213.5901 | 10.1450–10.8125 | 9.2745–10.7933 | 357.7344–388.5977 |
| Published xmllint · Bun | 3/3 | 415.0039–526.3906 | 211.7496–219.7890 | 11.5871–12.6329 | 10.5014–10.9545 | 193.5859–224.9570 |
| Rust compatibility shell · standalone native | 3/3 | 43.3516–46.0586 | 0.7873–0.8537 | Not comparable | Not comparable | 42.1641–44.8555 |
| Rust compatibility shell · WASM/Node | 3/3 | 221.9805–253.5273 | 0.9640–1.2227 | 0.1170–0.1532 | 0.0286–0.0368 | 206.0703–232.8633 |
| Rust compatibility shell · WASM/Bun | 3/3 | 360.3281–410.1172 | 1.2023–1.3546 | 0.1843–0.2038 | 0.0268–0.0344 | 283.3125–307.4062 |

A separate diagnostic found that `document.eval(string)` skips immediate compiled-expression disposal when evaluation throws. The failing check and source show `compiledXPathEval()` can throw before `xpathCompiled.dispose()`, outside a `finally`. Wrapper tracking is not a leak measurement: weak references and a FinalizationRegistry can eventually free native resources. This affects failed queries and is distinct from the successful-query cost cohort. Explicitly owning a compiled expression and disposing it in `finally` passes the separate control on both Node and Bun. Instrumented diagnostics never enter cost cells.

Explicit-ownership diagnostic: 4/4 host/mode checks passed. See [original failing checks](libxml-boundary-qualification.json) and [error-path control](libxml-boundary-v2-qualification.json). Synchronous outstanding-wrapper counts cannot establish retained C bytes or indefinite growth.

Separate timing diagnostics confirm that the 1,000-item input avoids the stored-document path, while the 10,000-item input uses it. The frozen command switches away from its small-input prefix path above 256 KiB. The table below times actual stored parsing, optional transformation and scalar querying; it includes awaits, yields and process-wide GC/worker CPU during each method. These are instrumented single-process diagnostics, excluded from all performance cells. They identify work on the stored path without establishing algorithmic complexity or a standalone parser cost.

| Host / 10,000 items | Stored parse CPU s | Transform CPU s | Scalar query CPU s |
|---|---:|---:|---:|
| node | 6.532872 | 0.000150 | 4.746989 |
| bun | 7.701767 | 0.000731 | 4.690669 |

The first diagnostic harness tried CommonJS resolution of import-only package exports and failed before engine execution on both hosts. Its failed records are preserved; the corrected diagnostic resolves the exact declared ESM import paths. Neither attempt changes package bytes or qualifies additional production behavior. [Method timing receipts](xml-attribution-v2.json), [path-selection source](xml-path-source-analysis.json) and [independent diagnostic verification](xml-attribution-integrity.json) preserve that boundary.

[Fixture bytes and exact scalar oracle](xml-xpath-fixtures.json) · [Frozen driver and engine receipts](xml-xpath-run-receipt.json) · [Candidate artifact](libxml-install-receipt.json) · [Tagged source recipe](libxml-source-receipt.json) · [Native library closure](xml-native-closure.json) · [Existing engine overlap](libxml-baseline-overlap.json) · [All costs and trial keys](xml-xpath-summary.json) · [Independent verification](xml-xpath-integrity.json).

The audit remains active through 25 December 2026, 16:36:17 UTC. The initial report remains unchanged.
