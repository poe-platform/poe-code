# Same SQL work across database implementations — interim

Every route receives identical SQL: create a table, insert 1,000/10,000/100,000 rows in batches of 200, create an index, update selected rows, delete selected rows, then group count/sum/min/max into 17 ordered results. Expected integers and labels are computed independently in Python. Every saved result is validated after the measured process exits. This is in-memory SQL; it does not qualify persistence, concurrent writers or general dialect compatibility.

Cells show **kernel whole-process peak RSS range in MiB / median user + system CPU seconds (successful cold processes / attempts)**. Startup, runtime, loading, input copies and output writes are included. Ten trials are planned per qualified cell; cells with fewer successes are provisional. The 250 ms final idle is included in wall time, not charged as 250 ms CPU. Peaks are observed high-water marks, not deployment guarantees.

| Implementation | Host | 1,000 rows | 10,000 rows | 100,000 rows |
|---|---|---:|---:|---:|
| Native SQLite · Node | node | 51.3–53.3 / 0.0263 (10/10) | 52.8–54.7 / 0.0328 (10/10) | 70.8–71.5 / 0.0951 (10/10) |
| Native SQLite · Bun | bun | 27.1–27.7 / 0.0128 (10/10) | 30.0–30.3 / 0.0189 (10/10) | 44.3–44.8 / 0.0963 (10/10) |
| Published TypeScript compatibility engine | node | 120.6–123.2 / 0.3552 (10/10) | 175.6–192.3 / 2.5315 (10/10) | Qualification failed; no successful cost |
| Published TypeScript compatibility engine | bun | 136.3–151.3 / 0.5676 (10/10) | 194.8–210.9 / 2.2660 (10/10) | 537.9–686.9 / 168.3710 (8/10) provisional |
| Rust compatibility shell · native executable | native | 21.2–29.7 / 0.0270 (10/10) | 30.5–38.6 / 1.6912 (10/10) | Qualification failed; no successful cost |
| Rust compatibility shell · WASM | node | 220.9–221.6 / 0.4425 (10/10) | 221.1–223.2 / 2.9711 (10/10) | Qualification failed; no successful cost |
| Rust compatibility shell · WASM | bun | 343.8–398.7 / 0.6736 (10/10) | 352.1–400.4 / 3.0112 (10/10) | Qualification failed; no successful cost |
| Official SQLite WASM · direct API | node | 84.6–86.6 / 0.1203 (10/10) | 86.0–88.2 / 0.1539 (10/10) | 103.0–107.5 / 0.3397 (10/10) |
| Official SQLite WASM · direct API | bun | 99.2–106.4 / 0.1806 (10/10) | 109.5–115.2 / 0.2420 (10/10) | 121.5–129.7 / 0.4083 (10/10) |
| Published sqlite3 + sql.js WASM | node | 113.6–117.8 / 0.2668 (10/10) | 118.6–121.7 / 0.3436 (10/10) | 158.6–171.5 / 0.7465 (10/10) |
| Published sqlite3 + sql.js WASM | bun | 121.5–133.2 / 0.2795 (10/10) | 167.6–179.8 / 0.3919 (10/10) | 236.0–265.9 / 0.7455 (10/10) |
| sql.js WASM · direct API | node | 80.5–87.6 / 0.1157 (10/10) | 82.5–86.7 / 0.1449 (10/10) | 106.4–115.1 / 0.3330 (10/10) |
| sql.js WASM · direct API | bun | 93.5–103.7 / 0.1760 (10/10) | 108.1–120.1 / 0.2502 (10/10) | 149.4–159.4 / 0.4864 (10/10) |
| Published DuckDB WASM | node | 568.1–592.7 / 1.7226 (10/10) | 589.9–611.8 / 2.1783 (10/10) | 727.0–793.1 / 5.6428 (10/10) |
| Published DuckDB WASM | bun | 604.6–640.3 / 2.2178 (10/10) | 634.8–692.4 / 2.9197 (10/10) | 799.9–853.6 / 7.1187 (10/10) |
| PostgreSQL WASM · PGlite direct API | node | 683.0–795.7 / 1.8486 (10/10) | 732.1–771.2 / 1.9822 (10/10) | 750.6–821.2 / 2.4388 (10/10) |
| PostgreSQL WASM · PGlite direct API | bun | 955.4–990.7 / 2.1947 (10/10) | 961.7–1024.1 / 2.3069 (10/10) | 1082.4–1138.5 / 2.8844 (10/10) |

Rust uses the same frozen source revision and native/WASM binaries as the main report, with NativeOnly/forceNative and no TypeScript fallback. Its 90-second command limit and 2 GiB logical memory allowance remain explicit. Native Rust is a standalone shell process and excludes a Node bridge; its low process footprint is not the cost of importing the Rust/WASM package into Node. [Exact Rust artifacts and invocation](sql-rust-receipt.json).

On this 100,000-row task, both Rust/WASM hosts remained running until the external audit stopped them at 180 seconds: the configured 90-second setting did not end execution within that interval. Native Rust instead returned `Command timed out` at about 90 seconds. These observed outcomes are distinct; a configured timeout is not evidence of effective interruption for every workload.

Failed-work observations are kept separate below. Sampled RSS is a lower bound on the transient peak; sampled CPU is the last observed process counter. Neither number is a successful task cost. Kernel usage, where available, describes the failed process only. The force-killed Node trial has no engine wait4 receipt, so its fallback launcher totals are omitted.

| Failed run key / stage | Reason | Elapsed s | Maximum sampled RSS MiB | Last sampled CPU s | Failed-process kernel RSS MiB / CPU s |
|---|---|---:|---:|---:|---:|
| sql-matched-qualification-node-sqlite-command-large / qualification | Audit 180-second process deadline | 180.011 | 533.8 | 171.58 | Unavailable |
| sql-rust-qualification-native-large / qualification | Configured command timeout | 90.479 | 80.4 | 88.91 | 80.4 / 88.928 |
| sql-rust-qualification-node-large / qualification | Audit 180-second process deadline | 180.015 | 281.6 | 173.01 | Unavailable |
| sql-rust-qualification-bun-large / qualification | Audit 180-second process deadline | 180.025 | 361.6 | 170.98 | Unavailable |
| sql-matched-cold-09-bun-sqlite-command-large / cold trial | Audit 180-second process deadline | 180.015 | 583.0 | 166.05 | Unavailable |
| sql-matched-cold-10-bun-sqlite-command-large / cold trial | Audit 180-second process deadline | 180.023 | 569.3 | 169.35 | Unavailable |

The published default `sqlite3` 0.0.41 route uses its TypeScript compatibility engine. Its 100,000-row Node qualification hit the audit’s 180-second limit. The process-group stop prevented an engine-child usage receipt, so the fallback launcher RSS/CPU must not be treated as an engine measurement. The Bun qualification completed; its cold successes and any failed attempts are counted above.

The configured `sqlite3` route uses the published `engine` option with exact `sql.js` 1.17.0 WASM. A small `executeStatement` adapter maps sql.js `values` to the contract’s `rows` and rejects bindings because this fixture uses literal SQL. Passing the unadapted object originally produced empty output: all six rejected qualifications remain in the evidence and receive no successful costs. This is an audit configuration, not a production change. The direct sql.js cohort uses the same exact engine artifact and whole SQL string. The command route parses statements and emits CSV, while direct APIs serialize JSON; their cost difference is not solely a wrapper allocation.

Official SQLite WASM is `@sqlite.org/sqlite-wasm` 3.55.0-build1 (SQLite 3.55.0); Node’s native SQLite reports 3.54.1 and Bun’s reports 3.53.2. PGlite is 0.6.4. DuckDB is the exact published command package 0.0.1. These are different engines, versions and integration boundaries. Direct API results omit future SafeFS/worker/budget integration. All frozen package and runtime identities remain in the linked receipts.

Repeated-use results below use three independent processes per medium route, each making twenty calls with one API handle. Every call drops/recreates the table. DuckDB workers can restart per command despite reuse of the command object. Peak RSS applies to the whole twenty-call process, never twenty independent cold samples. CPU during a call includes all threads in that process; later-call CPU excludes setup and teardown. The settled observation occurs about 250 ms after close with driver/module references still live, so it is not a full-GC or leak measurement.

| Implementation / host | Processes | Whole-process peak range MiB | Total CPU range s | First-call CPU range s | Later-call median CPU range s | Settled RSS range MiB |
|---|---:|---:|---:|---:|---:|---:|
| Native SQLite · Node / node | 3/3 | 53.9570–54.8359 | 0.1554–0.1603 | 0.0060–0.0061 | 0.0063–0.0064 | 53.5977–54.4766 |
| Native SQLite · Bun / bun | 3/3 | 35.8711–38.1719 | 0.1347–0.1536 | 0.0065–0.0067 | 0.0058–0.0065 | 34.1289–34.1875 |
| Published TypeScript compatibility engine / node | 3/3 | 255.1953–271.7305 | 36.9503–38.7836 | 2.4179–2.7031 | 1.7612–1.8654 | 235.6289–257.1172 |
| Published TypeScript compatibility engine / bun | 3/3 | 253.7305–259.2305 | 26.1131–26.5685 | 2.1084–2.2379 | 1.2321–1.2674 | 148.8281–191.1602 |
| Rust compatibility shell · native executable / native | 3/3 | 31.8359–32.1680 | 33.8232–34.4340 | Not comparable | Not comparable | 31.8359–32.1680 |
| Rust compatibility shell · WASM / node | 3/3 | 221.5039–221.6992 | 47.8066–48.8177 | 2.6642–2.7324 | 2.3593–2.4054 | 185.8594–189.2109 |
| Rust compatibility shell · WASM / bun | 3/3 | 382.6719–409.4023 | 44.0649–45.0182 | 2.5197–2.6222 | 2.1568–2.1866 | 215.4688–216.2422 |
| Official SQLite WASM · direct API / node | 3/3 | 85.8633–88.8203 | 0.4471–0.4925 | 0.0874–0.0936 | 0.0125–0.0139 | 77.9375–84.3711 |
| Official SQLite WASM · direct API / bun | 3/3 | 116.0938–120.5859 | 0.5128–0.6039 | 0.1292–0.1713 | 0.0118–0.0138 | 89.5391–96.9648 |
| Published sqlite3 + sql.js WASM / node | 3/3 | 127.5586–130.2031 | 1.1067–1.1580 | 0.1595–0.1695 | 0.0361–0.0378 | 127.2695–130.0781 |
| Published sqlite3 + sql.js WASM / bun | 3/3 | 221.7305–239.7383 | 1.1616–1.1946 | 0.2395–0.2575 | 0.0335–0.0361 | 126.0938–130.5938 |
| sql.js WASM · direct API / node | 3/3 | 85.0234–88.4609 | 0.4243–0.4316 | 0.0946–0.1004 | 0.0108–0.0117 | 80.2266–82.6172 |
| sql.js WASM · direct API / bun | 3/3 | 114.4062–119.4922 | 0.4892–0.5644 | 0.1318–0.1689 | 0.0114–0.0149 | 86.9570–90.8984 |
| Published DuckDB WASM / node | 3/3 | 790.0352–823.7891 | 28.6815–28.9843 | 1.9318–2.0486 | 1.3634–1.3876 | 493.4414–577.5273 |
| Published DuckDB WASM / bun | 3/3 | 799.2969–836.2695 | 33.4141–34.2100 | 2.7209–2.8004 | 1.6102–1.6330 | 426.8789–490.5273 |
| PostgreSQL WASM · PGlite direct API / node | 3/3 | 746.7812–794.0664 | 2.9305–2.9592 | 0.0999–0.1123 | 0.0490–0.0522 | 656.2109–669.6836 |
| PostgreSQL WASM · PGlite direct API / bun | 3/3 | 973.5156–996.8906 | 3.2900–3.6260 | 0.1792–0.2062 | 0.0474–0.0541 | 652.6211–890.4727 |

Native Rust uses its unchanged earlier driver: 250 ms idle after each call, then disposal without an additional idle. Its final RSS cell is the immediate disposal marker, and its coarse 10 ms CPU markers are omitted from the first/later-call columns. The JavaScript-hosted rows use the post-close 250 ms marker described above. These observations do not establish equivalent garbage-collection or retention behavior. The Rust receipt annotates an initial prose error about an extra disposal delay; actual driver bytes never changed.

Separate instrumented diagnostics time actual default-engine statement calls. These are excluded from all cost cells. At 10,000 rows, the single `UPDATE` dominates measured statement CPU in both runtimes; this identifies a concrete follow-up area without proving the underlying algorithm or explaining all process CPU.

| Diagnostic | INSERT CPU s | UPDATE CPU s | DELETE CPU s | SELECT CPU s |
|---|---:|---:|---:|---:|
| node / small | 0.0487 | 0.0604 | 0.0086 | 0.0233 |
| bun / small | 0.1204 | 0.1318 | 0.0254 | 0.1363 |
| node / medium | 0.3071 | 1.7773 | 0.1105 | 0.1591 |
| bun / medium | 0.5242 | 1.1370 | 0.0635 | 0.2616 |

The frozen TypeScript source explains why update size matters: supplying an existing row ID disables the fast conflict index, so each updated row scans the full table; the implementation also reduces all rows to recompute the next ID after each update. For this fixture, 100,000 rows and 5,264 updates imply 526.4 million visits in each of those loops. These are source-derived counts, not measured allocations or CPU counters. [Exact source, lines and scope](sql-update-source-analysis.json) keeps that analysis separate from the timed evidence.

The configured sql.js adapter runs synchronously on the caller thread. Successful results here do not qualify cancellation, enforced engine-memory limits, bindings, or persistent SafeFS storage. The measured API configuration is evidence for engine selection; it is not a finished bounded command integration.

[Frozen SQL and independent expected rows](sql-matched-fixtures.json) · [Original cohort receipt](sql-matched-run-receipt.json) · [Configured-engine receipt](sql-matched-injected-v2-receipt.json) · [Direct sql.js receipt](sqljs-direct-receipt.json) · [Injection correction](sql-matched-injection-correction.json) · [Statement diagnostics](sql-statement-attribution.json) · [All trial keys and outcomes](sql-matched-summary.json) · [Independent verification](sql-matched-integrity.json).

The audit remains active through 25 December 2026, 16:36:17 UTC. These results supplement the initial report; they do not replace its historical evidence.
