# Safe Bash installed bundle profiles

Keep default command behavior and an explicit `/full` aggregate. Applications compose an empty `Shell` and `CommandRegistry` from `/shell` with selected command plugins. Existing root named imports must also eliminate unused optional engines under ordinary ESM bundling.

## Packaging decisions

Enter private commands through their original source graph instead of feeding independently bundled workspace outputs into a second bundle. Preserve explicitly prebuilt transformations such as Pandoc's Lua runtime. Make the PDF AST workspace a canonical package owner shared by command subpaths and the public SDK.

Separate synchronous CSV lexical/helpers from CLI descriptor barrels, and move generic ZIP handling to the office package. Optional command adapters register synchronous evaluators when their factories are selected. Only reviewed private command facades are declared free of import-time effects; retain Buffer installation, native loaders and vendored PDFJS iterator initialization. Transfer the source facade policy to generated chunks using their actual initializer contributions; give Buffer its own entry so its effect does not retain unrelated commands.

A seven-PDF-command minified source recipe measured 7,160,948 bytes before graph deduplication and 1,355,630 afterward. This measurement identifies repeated embedded engines, rather than assuming every new dependency byte is waste. Installed acceptance also detected two decoder copies when command plugins and the PDF SDK were combined.

## Maintained acceptance

Run `npm run verify:safe-bash-profiles -- <installed-consumer-directory>` against installed tarballs or exact public versions. The scoped release workflow runs it before publication. It bundles without checkout aliases or exclusions, totals every emitted static JavaScript/Wasm/data module, reports deltas against core, asserts excluded engines, and boots each profile in Miniflare/workerd. Profiles cover both shell and root core imports, Python with LLM, one PDF, several PDF commands plus SDK, CSV, CSV/XLSX, selected Git, and the full export surface.

Default ESM profiles use esbuild's normal unsplit output. Additional shell, Python/LLM and full profiles enable code splitting and count every generated chunk. Esbuild emits orphan dynamic-import chunks from unused aggregate exports when splitting is enabled; use `/shell` and explicit command paths for that configuration. Root named shell/Python/LLM/default-registry/regex bindings also get separate facade ownership.

Budgets are derived from measured installed tarballs: 2% total growth, plus 5% growth of each incremental delta with a 16 KiB minimum allowance. They are regression budgets, separate from Cloudflare's deployment limit. The initial qualification measurements below are historical; later reviewed measurements are recorded separately.

| Profile | Static bytes | Delta from core |
| --- | ---: | ---: |
| core | 4,511,475 | 0 |
| rootCore | 4,518,173 | 6,698 |
| pythonLlm | 4,773,428 | 261,953 |
| pdf | 5,584,820 | 1,073,345 |
| multiplePdf | 5,662,677 | 1,151,202 |
| csv | 6,217,430 | 1,705,955 |
| csvXlsx | 6,451,765 | 1,940,290 |
| git | 9,866,010 | 5,354,535 |
| baseRegistry | 6,014,924 | 1,503,449 |
| registryWithRegex | 6,014,961 | 1,503,486 |
| enabledConsumer | 6,079,876 | 1,568,401 |
| full | 25,001,199 | 20,489,724 |
| rootPythonLlm | 4,780,517 | 269,042 |
| splitCore | 4,434,552 | -76,923 |
| splitPythonLlm | 4,695,775 | 184,300 |
| splitEnabledConsumer | 5,995,120 | 1,483,645 |
| splitFull | 24,845,451 | 20,333,976 |

The Python/LLM baselines additionally include the integrated template store, template YAML handling, extraction ranges, key aliases, and Python LLM capability/module changes since `c7d1b86e90`. These profiles grew by 30,386–30,900 bytes in total (25,823 bytes incremental for Python/LLM after core growth). The installed graph retains the selected Python and LLM modules; unrelated profiles remain within their previous budgets. The root facade regression was fixed independently: command bootstrap declarations no longer force every command chunk into root imports, reducing measured root overhead from 92,347 to 6,708 bytes without changing its budget. Only the three Python/LLM baselines were updated; growth tolerances and runtime/engine assertions remain unchanged.

The Worker checks pipeline streaming, canonical filesystem writes, abort-reason identity, selected PDF inspection, CSV/XLSX conversion and Git initialization/status. Python execution and LLM responses use injected test hosts, without model requests. Installed type fixtures verify shell/full identity and selected command contracts; existing Node/Bun publication fixtures cover normal import behavior.

### October 4 installed qualification

A clean build of `0f945f4c80` was packaged and installed in an isolated consumer. The following profiles exceed the previous reviewed budgets and use these measured baselines. The PDF comparison starts at `04f444c87f`; the remaining comparison starts at `31a469c382`.

| Profile | Static bytes | Delta from core |
| --- | ---: | ---: |
| pdf | 3,170,868 | 1,457,450 |
| multiplePdf | 3,368,599 | 1,655,181 |
| csv | 3,570,816 | 1,857,398 |
| csvXlsx | 3,878,506 | 2,165,088 |
| baseRegistry | 6,437,743 | 4,724,325 |
| registryWithRegex | 6,437,780 | 4,724,362 |
| enabledConsumer | 6,925,045 | 5,211,627 |
| full | 73,465,105 | 71,751,687 |
| splitEnabledConsumer | 6,836,666 | 5,123,248 |
| splitFull | 73,026,105 | 71,312,687 |

Core measured 1,713,418 bytes. The stricter previous baselines remain for core, rootCore, pythonLlm, rootPythonLlm, git, splitCore and splitPythonLlm because their total and incremental checks still pass. The 2% total and 5% incremental tolerances, 16 KiB minimum allowance, exact enabled-command inventory, engine exclusions, shared PDF decoder check and Worker assertions are unchanged.

The source audit identifies supported additions: caller-backed PDF parsing, retained font/CMap/Type1 data, editing and staged output; streamed CSV/XLSX input/output and retained workbook, worksheet and ZIP storage; retained archive/copy/XML/diff command data; and streamed yq JSON, stdout, split-file and in-place output. Full also includes expanded Pandoc retained document conversion, image resources and Lua execution. These features remain selected by the profiles that expose them.

Source moves are not counted as added functionality. In particular, the HarfBuzz and font-normalization data moved from the ssconvert command to the spreadsheet engine with identical contents. The installed graph contains one copy of those modules and one canonical PDF AST owner. The identical shuf/dd descriptor implementations and four nested Pako 1.0.11 dependency lock entries already existed at the previous baseline; this refresh does not claim to eliminate that historical duplication. Individual new-path byte contributions include refactors and therefore are not treated as a net growth decomposition.

The PDF help-path correction reduces a source command bundle but does not reduce these installed profile totals; no installed saving is claimed. Two independent runs of the ordinary installed verifier passed all 17 Worker profiles and both portable network/SafeJS conditions, without budget bypasses, bundler exclusions, aliases or consumer rewrites.

### November 16 CSV/XLSX qualification

Installed scoped tarballs built from `424934a8` reproduce the CSV/XLSX rejection:
3,957,421 bytes exceed the 3,956,077-byte ceiling. Refresh only `csvXlsx` to the
measured 3,957,421-byte baseline. All other baselines, the 2% total and 5%
incremental tolerances, engine exclusions and Worker assertions stay unchanged.

Against the October 4 `0f945f4c80` measurements, core grows from 1,713,418 to
1,755,580 bytes; CSV grows from 3,570,816 to 3,633,314; CSV/XLSX grows from
3,878,506 to 3,957,421. Of the 78,915-byte CSV/XLSX increase, 42,162 bytes are
shared core growth, 20,336 are additional CSV-profile growth, and 16,417 are
additional XLSX-over-CSV growth. These are profile differences, not a per-module
or per-commit decomposition.

The 384 contributing inputs retain one spreadsheet engine, one XLSX AST/format,
one XML AST, and the selected office-package, compression and Pako code. The
source comparison covers shell/cache and filesystem repairs; Shift-JIS and
formula corrections; bounded XML attributes, character and frame handling;
and XLSX comment geometry/printing preservation. No unrelated format or
duplicate engine was identified. The ordinary installed verifier passed all
17 profiles and portable Worker command checks, including both network/SafeJS
conditions and local/remote image, Pandoc and entropy checks. The six static and
dynamic Node-import rejection tests also passed.

### October 4 bounded-hostname qualification

A clean build of `832bb112f0` was packed and installed in an isolated consumer. The unchanged verifier reproduced the registry rejection: 6,721,017 bytes exceeded its 6,566,498-byte cap. Only these four profiles exceeded their previous total budgets:

| Profile | Static bytes | Delta from core |
| --- | ---: | ---: |
| baseRegistry | 6,721,017 | 5,007,525 |
| registryWithRegex | 6,721,054 | 5,007,562 |
| enabledConsumer | 7,213,453 | 5,499,961 |
| splitEnabledConsumer | 7,125,253 | 5,411,761 |

Core measured 1,713,492 bytes. The other thirteen baselines remain unchanged, including the stricter PDF, Git and full-profile baselines. The 2% total and 5% incremental tolerances and 16 KiB minimum allowance are unchanged; these remain regression budgets, not deployment limits.

The main new contributor is bounded Unicode hostname processing in HTML-to-Markdown. Comparing that command's source at the previously qualified `0f945f4c80` and `832bb112f0`, with identical browser/ES2022 minification and shared dependencies external, gives 59,174 and 310,240 bytes respectively. The current source metafile attributes 166,349 bytes to the UTS #46 mapping table and 73,102 to its validation expressions. New stored destination validation, IDNA, normalization and Punycode modules preserve processing through caller-backed text with bounded native probes. The same interval also adds retained patch, diff and XML command paths.

Those command-only figures are attribution evidence, not an exact decomposition of the installed registry delta: packaging and consumer tree shaking select a different graph. The installed metafiles retain one HTML-to-Markdown input in each selecting profile (291,804 bytes in baseRegistry, 291,764 in enabledConsumer and 291,698 in splitEnabledConsumer), with no separate tr46 input. Core retains neither HTML-to-Markdown nor tr46. No functionality, imports or assets were excluded to fit the budgets.

The ordinary verifier passed all 17 installed Worker profiles and both portable network/SafeJS conditions with the four measured baselines. Engine exclusions, the exact command inventory, duplicate-runtime and shared-PDF checks, Git asset ownership and all Worker behavior assertions remain unchanged.

### October 4 retained PDF editing qualification

A clean build of `09289abd98133fe4854c7cb7cdc42d97c6ad5859` was packed and installed in an isolated consumer. The unchanged verifier rejected `multiplePdf`: 3,442,346 bytes exceeded its 3,435,971-byte cap. Only this profile exceeded its previous total budget. Its measured baseline is now 3,442,346 bytes, with a 1,728,854-byte delta from the 1,713,492-byte core. The other sixteen baselines remain unchanged, including `pdf`, which measured 3,195,538 bytes.

Comparing the PDF workspace source at `e207ef805d1b76fb6df027a586094da3e22e8eed` and the captured source with the maintained browser/workerd/ES2022 minified build recipe and identical dependencies gives 1,596,154 and 1,604,040 bytes. The current diagnostic output exactly matches the maintained workspace build. The largest source contributions to the 7,886-byte increase are caller-backed metadata updates (+3,674 bytes), form field appearances (+2,327 bytes) and bounded indirect-object traversal (+1,031 bytes). These workspace figures support attribution, not an exact decomposition of installed consumer growth after tree shaking.

The installed `pdf` and `multiplePdf` graphs each retain one canonical `pdf-ast/index.js` input, contributing 1,375,461 and 1,481,421 bytes respectively. Both contain exactly two decoder diagnostics, representing the shared buffered and incremental decoders. No additional PDF runtime copy was found. Supported editing functionality remains enabled. The 2% total and 5% incremental tolerances, 16 KiB minimum allowance, platform limits and all runtime/engine assertions remain unchanged.

The ordinary verifier passed all 17 installed Worker profiles and both portable network/SafeJS conditions with this single measured baseline update, without bypasses, aliases or consumer rewrites. These measurements qualify the captured source above; subsequent integrated changes remain subject to the unchanged CI guards.


### October 5 Python/LLM and selected-engine qualification

The installed Python/LLM profile grew from its original 1,954,948-byte baseline to 2,043,312 bytes at `6f2ee4950f`, then 4,433,241 bytes at `7af6b95cce`. Two source changes explain the growth:

- Comparing the `llmCommands` source graph at `04f444c87f` and `7af6b95cce`, with identical browser ESM minification and external package imports, gives 79,079 and 142,283 bytes. Prompt routing, embeddings, fragments, tools, approval, diagnostics and Python-compatible formatting are supported additions. URL fragments also select shared character tables and codec aliases. These source figures support attribution, but are not an exact decomposition of installed bytes.
- `338f8647f6` connects tool diagnostics to JSON document indexing backed by SQLite. Each installed Python/LLM variant retained a 2,256,849-byte SQLite module, a 37-byte callback module and their JavaScript loader even when diagnostics were unused. An initial baseline update accepted this dependency; the implementation below supersedes that decision by removing the retention.

JSON document indexing now uses caller-backed paged records and a radix key index. Its resident page budget inherits SafeFS `defaultStorageCacheBytes`, shared across index and payload, plus the default `IntegerTable` value-entry capacity and its bounded radix branch pointers. Transfer/page widths remain 16 KiB; entry counts remain entries, not bytes. Parent links replace a resident nesting stack; child links retain first-key insertion order while duplicate keys replace their values. The existing parser, decimal tokens, code-point representation and parser controls remain in use. Index page allocations enforce the file limit; string payloads use a separate caller-backed file, matching the prior index-plus-spool limit semantics. Both stores share that single default page cache, cancellation propagates, and both backing descriptors close on success and failure.

Fresh installed tarballs built with the maintained workspace closure and `scripts/package-safe.mjs` produce these totals:

| Profile | Previous baseline | Installed static bytes | Delta from core |
| --- | ---: | ---: | ---: |
| pythonLlm | 4,433,241 | 2,094,016 | 378,943 |
| rootPythonLlm | 4,434,336 | 2,095,122 | 380,049 |
| splitPythonLlm | 4,426,539 | 2,090,714 | 375,641 |
| full | 77,435,707 | 75,087,520 | 73,372,447 |
| splitFull | 76,982,332 | 74,639,992 | 72,924,919 |

Core is 1,715,073 bytes. After integrating `1cc50bf358`, full profiles grew by 522 and 527 bytes; the stricter reviewed baselines remain 75,086,998 and 74,639,465 bytes. Python/LLM saves 2,339,225 bytes relative to its previous baseline, with no emitted assets. Independent review accepted the remaining 139,068-byte (7.11%) increase over the original Python/LLM baseline for the supported LLM additions and bounded paged index. The three Python/LLM variants now reject contributing SQLite implementation modules in addition to the existing unused-engine exclusions. A source graph regression test independently rejects SQLite imports. All static JavaScript, split chunks and assets remain included in totals; the 2% total and 5% incremental tolerances and 16 KiB allowance are unchanged.

The separately reviewed PDF baseline remains 3,234,703 bytes: caller-backed metadata, outline titles, font names and mutable writes explain its growth beyond the former cap by 417 bytes. The Git baseline remains 7,845,428 bytes with exactly one 6,110,078-byte library Wasm asset. Portable revision date filters through `gix-date` and Jiff, whitespace validation, path handling and scoped reads were added since its earlier qualification. These are source attributions, not an exact byte decomposition of Wasm growth. Other stricter baselines and shared-runtime assertions remain intact.

Validation covers 902 LLM tests, 40 bundling tests, package and verifier lint, and an independent stress review of spilled JSON, randomized duplicate keys, Unicode, cancellation and cleanup. An installed Worker executes 150 KB JSON tool diagnostics and checks duplicate-key output, Unicode escaping and staging cleanup. The normal qualification route verifies all 17 installed Worker profiles, 10 portable-export bundles and 12 portable Worker scenarios; no engine or runtime check is bypassed.

This records local installed-artifact qualification only. Public publication and provenance remain separate requirements; a queued release is not verified delivery.

### October 31 PDF extraction qualification

Clean packages built from `beb8fdf84815deed008daf46707c7e7bd903fda6`, packed and installed in an isolated consumer reproduce the CI failure: `multiplePdf` measures 3,511,461 bytes, 268 bytes above its 3,511,193-byte cap. Its measured baseline is now 3,511,461; the other sixteen baselines and the 2% total/5% incremental guards remain unchanged. Core measures 1,715,250 bytes, giving a 1,796,211-byte incremental PDF profile. The single-PDF profile remains within its prior budget at 3,235,203 bytes.

The installed graphs retain the same shared PDF command chunk and exactly two Flate decoder diagnostics in both PDF profiles; no duplicate PDF engine was found. Building PDF source at the previous baseline commit `bbcf69e059` and the captured revision with identical current dependencies and the maintained minified browser recipe measures 1,554,993 and 1,635,841 bytes. Added retained readers, form flattening/data, text ordering, HTML text streaming and raster handling account for the largest source contributions. These diagnostic figures establish source attribution, not an exact decomposition of the 69,115-byte installed-profile increase. The installed verifier exercises all 17 Worker profiles, portable exports and portable command scenarios with the measured baseline; no engines, behavior checks or consumer imports are bypassed. Publication remains a separate requirement.

### November 10 installed qualification

Fresh scoped artifacts from the existing checkout rooted at `7818e4db96`, including concurrent runtime edits, were packed with lifecycle scripts disabled and installed into an empty consumer. The unchanged verifier reproduced 17 absolute/incremental failures. These are emitted consumer bytes, including every static chunk and asset, rather than archive sizes. Only failing profiles receive new measured baselines:

| Profile | Previous baseline | Installed bytes / new baseline |
| --- | ---: | ---: |
| core | 1,715,877 | 1,750,969 |
| rootCore | 1,717,280 | 1,752,473 |
| pythonLlm | 2,095,516 | 2,149,318 |
| pdf | 3,234,703 | 3,301,952 |
| multiplePdf | 3,511,461 | 3,621,298 |
| baseRegistry | 6,721,017 | 6,872,392 |
| registryWithRegex | 6,721,054 | 6,872,429 |
| enabledConsumer | 7,213,453 | 7,397,103 |
| full | 75,086,998 | 80,537,517 |
| rootPythonLlm | 2,096,622 | 2,150,570 |
| splitCore | 1,711,634 | 1,747,898 |
| splitPythonLlm | 2,092,214 | 2,146,164 |
| splitEnabledConsumer | 7,125,253 | 7,305,556 |
| splitFull | 74,639,465 | 79,753,271 |

CSV (3,628,688), CSV/XLSX (3,952,649) and Git (7,856,047) still fit their previous baselines, which remain unchanged. The 2% total tolerance, 5% incremental tolerance, 16 KiB minimum allowance, forbidden imports, command inventory, Worker assertions and MCP OAuth limits are unchanged. This qualification changes budgets, not output sizes; the same tarballs produce the same before/after bytes.

Source comparisons use esbuild `bytesInOutput`, identical browser/workerd ES2022 minification and external package imports, comparing `8eea23b651` (the previous full qualification) with this checkout. These owner-level deltas attribute supported functionality; they are not an additive decomposition of the installed graph, which tree-shakes and shares dependencies differently:

| Source owner | Before | After | Main additions |
| --- | ---: | ---: | --- |
| media-codecs | 5,836,280 | 9,088,731 | Audio codec runtime +2,044,437; x264 runtime +1,155,665 |
| ImageMagick command | 168,637 | 1,995,741 | Font runtime 853,745; default font 152,124; image operations |
| FFmpeg command | 41,059 | 679,937 | Video/audio filters, frame checksums and stream controls |
| image-ast | 365,414 | 580,701 | WebP VP8 encoding, MIFF, Netpbm and JPEG handling |
| mp4-ast | 168,400 | 457,059 | Container adapters, packet handling and streaming |
| Pandoc command | 1,288,575 | 1,454,351 | Retained YAML values/parser and document conversion |
| Python command | 218,521 | 361,022 | Provisioning, package programs, build backends and metadata |
| shell entry | 1,378,374 | 1,408,035 | Shell expansion, array, read/mapfile, getopts and printf semantics |
| SQLite command | 165,448 | 203,429 | Recursive CTEs, derived columns and query output |
| Markdown engine | 82,387 | 98,394 | CommonMark/GFM parsing |
| XML engine | 56,882 | 63,551 | Predicate/query evaluation |

Against the separately reviewed PDF source `7d05680028`, PDF AST grows from 1,617,481 to 1,647,672 bytes. Linearized/QDF writers contribute 7,992/3,118 new bytes; raster and text extraction account for further growth. QPDF also grows by 39,523 bytes against `8eea23b651`, including linearization checking/reporting. These paths remain selected by the PDF profiles.

Installed metafiles retain one canonical image implementation (1,101,741 bytes plus its 29-byte facade), one media command chunk (9,735,336 bytes), and one PDF command chunk shared by both PDF profiles (1,441,215/1,572,742 retained bytes). The media source metadata contains one codec runtime and one x264 runtime. The embedded CSV Python worker contributes 30,086,674 bytes only in full profiles. Git selects one 6,084,801-byte Wasm asset. No new accidental duplicate owner was found; removing these selected implementations would remove supported behavior. Narrow profiles continue to reject unrelated engines, Python/LLM rejects SQLite, and enabled consumers reject a duplicate shell runtime.

The ordinary installed verifier, without metadata instrumentation or budget overrides, passes all 17 Worker profiles, 10 portable exports and 14 portable command scenarios. MCP consent/OAuth/account lookup measure 9,658/19,579/145,095 bytes under their unchanged limits. All 323 focused packaging tests and changed-script lint pass, retaining self-contained bundle checks while accepting FFmpeg/ffprobe's exact declared checksum dependency.

This is profile-gate qualification, not a successful complete release. Additional checks found a browser smoke failure where the ExifTool help fixture rejects the shell's directory-tracking call, and repository lint errors in generated codec files. The broad Node smoke fixture cannot establish absent private workspaces from this nested consumer because Node can resolve the parent checkout's dependencies. Publication and the broader release sequence remain unverified.

The follow-up qualification fixes that ExifTool fixture by withholding the optional `trackDirectory` capability. Every file-operation method still throws. Before the change, the installed help fixture fails with a shell internal error; afterward, all three help aliases pass under Node, Bun and the installed browser suite. The standalone command tests continue to reject all VFS access and verify literal filenames after `--`.

Fresh scoped tarballs from the shared checkout during integration through `0433d40fb2` measure core 1,752,173 bytes, Python/LLM 2,150,522, full 80,669,869 and split full 79,883,739. The earlier failing release measured 1,752,173, 2,150,522, 80,625,975 and 79,840,681 respectively. This fixture-only correction changes no consumer bytes or baselines; these shared-checkout measurements include subsequent concurrent command changes. The unchanged installed verifier passes all seventeen Worker profiles, ten portable exports and fourteen portable command scenarios within the previously qualified budgets. MCP consent/OAuth/account lookup remain 9,658/19,579/145,095 bytes. Publication remains unverified; passing these local gates does not establish completion of the release.

### November 14 image/media qualification

Fresh installed tarballs from `fa4db2e401` reproduce only the full and split-full
absolute-budget failures: 82,438,418 and 81,596,876 bytes against ceilings of
82,148,268 and 81,348,337. Those two measured totals become the new baselines.
All other baselines, the 2% absolute and 5% incremental tolerances, the 16 KiB
minimum allowance, engine exclusions and Worker checks remain unchanged.

Source comparisons against the previous qualification commit `ce906cdc27` use
identical esbuild browser/workerd ES2022 minification with package imports
external. These owner-level measurements attribute functionality; they are not
an additive decomposition of the differently shared installed graph:

| Source owner | Before | After | Added behavior |
| --- | ---: | ---: | --- |
| ImageMagick | 2,007,952 | 2,917,885 | ICC runtime 392,190 bytes; command operations, color/channel handling and filters |
| FFmpeg | 688,805 | 1,278,682 | Audio dialogue tables 174,829 bytes; audio/video filters and command handling |
| image-ast | 580,856 | 679,519 | PSD/PSB, SIXEL, DDS, Palm, SGI and other image codecs |
| mp4-ast | 457,059 | 475,461 | Container and packet handling |
| Pandoc | 1,454,351 | 1,458,889 | Document conversion |
| Python command | 361,022 | 361,022 | Unchanged |

The installed full graph retains one ICC runtime, one font runtime and one
media codec runtime including x264. Its canonical image entry contributes
1,199,936 bytes; the media chunk contributes 9,768,130 bytes. The embedded CSV
Python worker remains 30,086,674 bytes, selected only by full profiles. No
duplicate of these engines accounts for the growth.

Full and split-full JavaScript totals are 76,278,176 and 75,436,634 bytes,
identical to CI for the same commit. The locally built Git Wasm is
6,160,242 bytes, 15,724 bytes larger than CI's 6,144,518-byte asset; this difference
is confined to the single selected Wasm asset. The Git-only profile remains
within its existing budget. Core remains 1,753,857 bytes. Baseline qualification
does not change runtime code or emitted consumer bytes in TypeScript or Rust.

The maintained build completes 316 declared workspace build tasks and the root
suffix stages. All 502 focused packaging tests pass, as do all 17 size/Worker
profiles, ten portable export graphs and the unchanged MCP limits. Complete
portable-command qualification remains unproven: streamed Markdown operand and
YAML scenarios intermittently exceed the existing 30-second deadline. An
isolated successful operand conversion still performs 10,845 remote page reads
and 1,946 writes for 16 KiB of input. No deadline or assertion was relaxed.
Successful publication remains a separate requirement.

## Git asset audit

The historical Git Wasm grew from 2,878,331 to 5,310,726 bytes. Changes between the containing source revisions include signing (Ed25519/OpenSSH SSHSIG/OpenPGP), hooks/core.hooksPath, SSH transport and known_hosts, server hooks, standalone native host filesystem and credentials, upload-pack/receive-pack and SSH-to-HTTPS fallback. The packaging script selects the `git_rust.wasm` library artifact, not the separate `git-rust` executable. Native host filesystem/process/credential-helper adapters live in `src/main.rs`; their presence in the source diff is not evidence that those adapters caused library Wasm growth. The library includes portable crypto, hooks, SSH and wire modules. These are supported features, not demonstrated duplicate copies. This change preserves them. Core and unrelated profiles must carry zero Git assets; the selected Git profile must carry exactly one Wasm and execute repository initialization/status. The initial packed asset was 5,338,726 bytes; after integrating upstream Git changes, the verified packed asset is 5,338,654 bytes, with one copy in Git/full and zero in unrelated profiles. Native-only code splitting would need a separate behavior-qualified compiler change.

## Consumer composition

`agentCommands()` retains its GH-enabled default; `baseAgentCommands()` selects
the shell registry without GH/Git and accepts the same family limits. Add the
explicit GH plugin wherever the application enables it. The split consumer baseline was measured against a 4,949,378-byte core.
The maintained `enabledConsumer` profile preserves the independently captured 121-command application inventory. Use named `baseAgentCommands` and `createBoundedRegexProvider` imports from `/registry` alongside `Shell` from `/shell`. Add these explicit plugin imports, retaining the application's existing per-family resource options:

```ts
import { Shell } from "@poe-platform/safe-bash/shell";
import { baseAgentCommands, createBoundedRegexProvider } from "@poe-platform/safe-bash/registry";
import { bcCommands } from "@poe-platform/safe-bash/commands/bc";
import { csvcutCommands } from "@poe-platform/safe-bash/commands/csvcut";
import { csvgrepCommands } from "@poe-platform/safe-bash/commands/csvgrep";
import { diff3Commands } from "@poe-platform/safe-bash/commands/diff3";
import { fdCommands } from "@poe-platform/safe-bash/commands/fd";
import { htmlqCommands } from "@poe-platform/safe-bash/commands/htmlq";
import { lessCommands } from "@poe-platform/safe-bash/commands/less";
import { unrtfCommands } from "@poe-platform/safe-bash/commands/unrtf";
import { yqCommands } from "@poe-platform/safe-bash/commands/yq";
import { ddCommands } from "@poe-platform/safe-bash/dd";
import { yesCommands } from "@poe-platform/safe-bash/yes";
```

Compose these plugins through `shell.use()` or their public `setup(host)` contract, as the application's existing plugin does. Preserve its configured regex provider, filesystem limits and command limits rather than replacing them with example defaults. The installed acceptance checks the complete enabled inventory after initialization, streaming, VFS writes and cancellation.

This explicit registry entry also avoids the root aggregate’s unused dynamic
chunks when ESM splitting is enabled. This composition does not import the `op`, `node` or `safejs` plugins; the installed output explicitly rejects the secrets engine's runtime marker as well as unused document/media/Git engines. Preserve the existing policy removing `ln` and `readlink` after plugin setup. Those two commands belong to the shared filesystem family; registration policy does not prove their shared implementation bytes disappear. No bundler aliases, consumer source rewrites or exclusion plugins are required. Additional document/media/Git plugins remain explicit opt-ins and must be retained wherever the application enables them.

## Production qualification

Use an isolated, hash-verified snapshot of the real consumer's tracked and untracked integration edits. Preserve enabled commands, document/media/Git capabilities, filesystem limits, Python and LLM integration, and the intentional disabled command set. Run its maintained `bun scripts/deploy.ts --gate-dry-run <output>` route, with no deployment. Count upload modules rather than debug maps. The unchanged exact-pin consumer baseline reproduces 57,607.00 KiB uncompressed; compare the containing public version using the same source and minification setting.

Publication and production qualification remain required after source, packed-package and local checks pass. Store temporary output outside this document and remove it after reporting verification.

November 20 installed qualification measured `full` at 89,230,159 bytes and `splitFull` at 88,387,771 bytes. Both retain exactly one 5,736,957-byte Rust document/diagram WASM module and exclude its base64 JavaScript loader; the existing Git WASM contributes 6,159,190 bytes. The converter accounts for most of the increase over the November 14 baseline. Only these two full-profile baselines change; all smaller profile ceilings and the 2% total/5% incremental tolerances remain unchanged. The maintained verifier now checks that the full profiles retain one converter module and select its Worker loader.


## December 11 installed bundle baseline

Scoped packages built from `1fed26cd1e5b58573972a1e72ed115bb15bedbaf` were packed and installed into an isolated consumer. The unchanged verifier reproduced 30 absolute/incremental failures while all seventeen Worker profile smokes and engine-selection assertions passed. All seventeen absolute checks failed, so each receives its measured baseline below. The 2% total and 5% incremental tolerances, 16 KiB minimum allowance, exact command inventory, unused-engine exclusions, shared decoder checks and portable Worker scenarios remain unchanged. These are static emitted bytes, including split chunks and assets; they are not deployment limits or tarball sizes.

| Profile | Previous baseline | Installed bytes / new baseline |
| --- | ---: | ---: |
| core | 1,750,969 | 2,396,777 |
| rootCore | 1,752,473 | 2,398,137 |
| pythonLlm | 2,149,318 | 2,921,450 |
| pdf | 3,301,952 | 13,143,305 |
| multiplePdf | 3,621,298 | 13,497,168 |
| csv | 3,570,816 | 4,296,106 |
| csvXlsx | 3,957,421 | 4,768,603 |
| git | 7,845,428 | 8,889,983 |
| baseRegistry | 6,872,392 | 8,947,726 |
| registryWithRegex | 6,872,429 | 8,947,763 |
| enabledConsumer | 7,397,103 | 9,527,527 |
| full | 89,230,159 | 114,279,289 |
| rootPythonLlm | 2,150,570 | 2,922,732 |
| splitCore | 1,747,898 | 2,393,687 |
| splitPythonLlm | 2,146,164 | 2,918,580 |
| splitEnabledConsumer | 7,305,556 | 9,451,989 |
| splitFull | 88,387,771 | 117,039,602 |

The largest retained inputs describe the current graph. Minified input contributions and unminified source-section sizes below are separate measurements and must not be summed together:

- Core retains one 806,135-byte calendar chunk through built-in `printf` time formatting. Its unminified sections include 734,173 bytes of packed IANA timezone data, 153,069 bytes of Moment and 23,659 bytes of timezone handling. FUSE memory storage, devices, runtime, scoped traversal and the descriptor bridge contribute 46,838, 34,403, 20,331, 19,290 and 13,647 minified bytes respectively. The shell chunk contributes 775,929 bytes.
- PDF retains one 10,491,319-byte shared AST chunk. Its largest unminified source section is the 8,283,571-byte block-indexed CJK fallback font table; font resolution and raster rendering use this table for unembedded Japanese/Chinese glyphs, with per-owner allocation and block decoding. Standard font data, Unicode mappings, PDFJS font parsing and image decoding remain selected. The existing buffered/incremental decoder identity assertion passes for both PDF profiles. The `pdfinfo` adapter uses the shared `PdfDocument` and font-resolution APIs, which retain this graph even though inspection itself does not rasterize pages. Splitting those APIs to avoid font retention is a separate optimization; this measurement does not establish that every retained function executes in this profile.
- Python/LLM adds 524,673 bytes over core, including a 121,959-byte checksum WASM asset, 103,858 bytes of YAML support and the selected provisioning/LLM modules. SQLite remains excluded from these profiles.
- Base registry retains one selected 1,093,157-byte signatures WASM, a 1,208,557-byte Zstandard chunk, 260,710 bytes of SQLite command code, 240,521 bytes of OpenSSL command code and the selected numeric/float codecs. The generic registry composition retains `createExtraAgentCommands` through its supported `muscleMemory`/`sqlite3` options, so SQLite/OpenSSL code is reachable even when absent from the default runtime inventory. This refresh records that existing cost, without claiming ideal tree shaking. CSV/XLSX retains the spreadsheet graph; the Git profile retains one 6,472,418-byte Git WASM.
- Full retains one 16,948,152-byte Rust document/diagram converter WASM, the 30,086,674-byte embedded Python worker and the selected 9,770,525-byte media chunk. The latter contains the media runtime, x264 encoder and container adapters. Split full emits a 3,086,505-byte SafeJS chunk, including its portable Intl data, through the Node command's dynamic `createDefaultSafeJsRuntime` import. Its metafile assigns this implementation to one output chunk; it is absent as a contributing input in the unsplit profile, whose inlined dynamic graph is further eliminated by tree shaking. The difference is retained code, not a second interpreter copy. The converter's base64 JavaScript loader remains excluded. Its WASM has no custom/debug sections and only memory plus the seven `document_*` exports. The maintained build uses `--release`, size optimization, LTO and stripping. Embedded font data includes the 9,982,108-byte `DocumentCjkFallback.ttf`, alongside serif, sans, symbol and monospace fonts; this accounts for most of the converter's difference from the old 5,736,957-byte baseline.

These are input contributions, not an exact decomposition of growth since November: the available December 5 repository snapshot already contains the CJK table and calendar implementation with the old November budgets. This baseline refresh makes no claim of reducing output bytes or attributing the entire difference to FUSE. No imports, engines, fixtures or assets were removed or aliased to fit these measurements.

The source identifier above names the packaged candidate, not a claim that every later main commit was included. Its pending source edit was the Python integration fixture; unrelated lockfile and MCP manifest edits were present and are not attributed to these measurements. Later independently delivered SafeFS corrections remain subject to their own checks and the next installed candidate.

The ordinary installed verifier passes with these measured baselines: all seventeen Worker profiles, ten portable export graphs and fourteen portable command scenarios, including remote storage. PDF API sizing and MCP consent/OAuth/account checks also pass their unchanged limits; changed-script lint passes. The verifier uses the ordinary installed package graph without budget overrides, import aliases or fixture rewrites.
