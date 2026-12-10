# `@poe-platform/safe-bash-e2e`

End-to-end integration, chaos, and performance benchmark suite for `@poe-platform/safe-bash` and its upcoming zero-dependency Rust engine (`safe-bash-rs`).

## What This Package Covers

1. **100 End-to-End Integration Suites (2,008 Scenarios)**:
   - `shell-grammar-expansion.test.ts` — POSIX & Bash grammar, parameter expansions, indexed/associative arrays, functions, traps, arithmetic, `read`/`mapfile`, background jobs.
   - `pipelines-redirections-streams.test.ts` — Multi-stage pipelines, `PIPESTATUS`, FD duplication, heredocs, `/dev/null` & `/dev/zero`, `tee`, `sponge`, `split`, `paste`, `join`, `comm`, `diff`, `patch`.
   - `search-find-xargs-refactor.test.ts` — `rg`, `grep`, `find`, `fd`, `xargs`, `locate` across realistic multi-package TypeScript + Rust monorepo trees.
   - `text-processing-awk-sed.test.ts` — Complex `awk` and `sed` programs, `tr`, `cut`, `column`, `rev`, `tac`, `nl`, `fold`, `fmt`, `expand`, `unexpand`, `strings`.
   - `structured-data-jq-yq-xml-csv.test.ts` — `jq`, `yq`, `xmllint`, `xpath`, `mlr` (Miller), `csvlook`, `html-to-markdown` cross-format ETL pipelines.
   - `database-sqlite3-analytics.test.ts` — `sqlite3` DDL, joins, window functions, CTEs, triggers, transactions, `.mode csv`/`.mode json`, `.import`, `.dump`.
   - `archives-compression-integrity.test.ts` — `tar`, `zip`/`unzip`, `gzip`, `bzip2`, `xz`, `zstd`, `sha256sum`/`sha512sum`/`sha1sum`/`md5sum`/`cksum`, `xxd`, `od`, `hexdump`, `dd`, `file`, `cmp`, `base64`/`base32`.
   - `vfs-isolation-mounts-overlays.test.ts` — `OverlayFileSystem` copy-on-write, `MountFileSystem`, `ReadOnlyFileSystem`, symlinks, hardlinks, `chmod`, `umask`, `stat`, `du`, `df`, `tree`, `pathchk`, `mktemp`.
   - `math-system-utilities.test.ts` — `bc -l`, `expr`, `factor`, `seq`, `numfmt`, `envsubst`, `iconv`, `dos2unix`/`unix2dos`, `cal`, `date`, `timeout`, `getopt`, `id`, `uname`, `env`.
   - `budgets-cancellation-chaos.test.ts` — `ShellLimits` enforcement, `AbortSignal` cancellation, VFS byte quotas (`ENOSPC`), fork-bomb/expansion-bomb defense, and adversarial filename safety.
   - `benchmark-suite.test.ts` — Verification of the 26 end-to-end benchmark workloads and multi-run comparison report generator.
   - `diff-patch-merge-workflows.test.ts` — `diff`, `diff3`, `patch`, `comm`, `cmp`, and 3-way merge conflict resolution workflows.
   - `csv-data-science-csvkit-mlr.test.ts` — `csvcut`, `csvgrep`, `csvstat`, `csvsort`, `csvjoin`, `csvstack`, `csvsql`, `csvjson`, `in2csv`, `sql2csv`, `xan`, and `mlr`.
   - `html-xml-web-scraping.test.ts` — `htmlq`, `html-to-markdown`, `xmllint`, `xpath`, and `xq` scraping and structured extraction pipelines.
   - `session-state-persistence-snapshots.test.ts` — `ShellSession` state persistence, `snapshotState`/`restoreState`, functions, traps, and cwd/env isolation.
   - `graph-sorting-splitting-formatting.test.ts` — `tsort`, `sort`, `csplit`, `split`, `pr`, `fmt`, `fold`, `column`, `nl`, `paste`, and `join`.
   - `posix-builtins-special-semantics.test.ts` — `eval`, `exec`, `set`, `shopt`, `trap`, `readonly`, `local`, `declare`, `getopts`, `command`, `type`, `hash`, `umask`, `ulimit`, `wait`, and `kill`.
   - `grep-family-regex-engines.test.ts` — `grep`, `egrep`, `fgrep`, `rg`, `ag`, `ack`, `ugrep`, and `zgrep` regex and fixed-string search parity.
   - `document-media-conversion-pipelines.test.ts` — Zero-dep `magick`/`convert`/`identify`, `sips`, `exiftool`, `qpdf`, `pdftk`, `pdfunite`, `pdfseparate`, `pdfinfo`, `pdftotext`, `pdftohtml`, `pdfimages`, `pdftoppm`, `pdftocairo`, `mmdc`, `wkhtmltopdf`, `unrtf`, `docx`, and `xlsx`.
   - `real-world-agent-workflows.test.ts` — Autonomous coding-agent workflows: codebase audit, refactoring, test generation, SQLite telemetry, and release packaging.
   - `unicode-locale-byte-safety.test.ts` — `C.UTF-8` vs `LC_ALL=C` byte/codepoint semantics across parameter expansion, `wc`, `cut`, `rev`, `fold`, `sed`, `awk`, `grep`, `rg`, `iconv`, `printf`, and binary streams.
   - `concurrency-subshells-job-control.test.ts` — Background jobs (`&`, `$!`, `jobs`, `wait`, `kill`, `disown`), subshells `( ... )` vs `{ ...; }`, `<(...)`, `>(...)`, `PIPESTATUS`, `xargs -P`, and `sponge`.
   - `adversarial-parser-quoting-fuzz.test.ts` — 4-level nested `$()`, heredocs in `$()`, multi-FD heredocs, parameter expansion operators, `extglob`, brace expansion, and C-style arithmetic precedence/short-circuit/bases.
   - `ffmpeg-audio-video-media-pipelines.test.ts` — Zero-dep `ffmpeg` & `ffprobe` lavfi video/audio synthesis, filterchains, frame sequences, concat, `vstack`/`hstack`, `.srt`/`.vtt`/`.ass` subtitles, chapters, GIF, WAV/AIFF/AU/CAF, contact sheets, and HLS `.m3u8`.
   - `soffice-office-document-workflows.test.ts` — Zero-dep `soffice`/`libreoffice` TXT/MD/RTF/DOCX/CSV/XLSX/HTML/PNG/PDF conversions, `--cat`, `FilterData`, and `StarCalc` CSV filters.
   - `sqlite3-advanced-sql-window-cte-triggers.test.ts` — Window functions (`ROW_NUMBER`, `RANK`, `DENSE_RANK`, `NTILE`, `LAG`, `LEAD`, `FIRST_VALUE`, `NTH_VALUE`), recursive CTEs, triggers, `ON CONFLICT` upserts, `RETURNING`, savepoints, `ALTER TABLE`, `FILTER (WHERE ...)`, JSON1 (`json_each`, `json_tree`, `json_patch`), and `UNION`/`INTERSECT`/`EXCEPT`.
   - `awk-sed-advanced-programming.test.ts` — Recursive `awk` functions, multi-dimensional arrays, two-file joins, `getline`, paragraph mode, dynamic output redirections, and `sed` hold space (`h`/`H`/`g`/`G`/`x`), multi-line (`N`/`P`/`D`), and branching (`:label`, `b`, `t`).
   - `jq-yq-xq-complex-queries.test.ts` — Custom `jq` `def` functions, `reduce`/`foreach`, `walk()`, paths, `try`/`catch`, `label`/`break`, `@base64`/`@uri`/`@csv`/`@html`, regex builtins, ISO-8601 dates, `yq` multi-doc YAML & TOML pipelines, and `xq` XML extraction.
   - `apply-patch-xan-tabular-workflows.test.ts` — Atomic `apply_patch` multi-file add/update/move/delete envelopes, path traversal & non-atomic filesystem rejection, and high-speed `xan` (`headers`, `count`, `select -e/-f`, `slice -s/-l/-e/-i/-I/-S/-E/-B`).
   - `coreutils-filesystem-printf-formatting.test.ts` — `printf` numeric/float/escape/quoting conversions, `numfmt` SI/IEC/IEC-i scaling & delimited column formatting, `shuf`, `truncate`, `install -d/-D/-m/-C/--backup=numbered`, `cp`, `mv`, `ln -sr`, `touch`, `readlink`, `realpath`, `stat`, `chmod`, `ls`, `du`, and `find -printf`.
   - `binary-inspection-encoding-crypto-streams.test.ts` — `xxd` (`-p`, `-r`, `-i`, `-b`), `od`, `hexdump`/`hd`, `dd` (`conv=ucase,swab,notrunc,block,unblock,ebcdic,ascii`), `base64`/`base32`, `sha256sum`/`sha512sum`/`sha384sum`/`md5sum`/`cksum -c`, `cmp`, `strings`, `file` magic classification, `iconv`, `dos2unix`/`unix2dos`, `tac`/`rev`/`nl`/`expand`/`unexpand`/`fold`, `split`/`csplit`, `fmt`/`column`/`tsort`, `expr`/`bc`/`factor`, and `getopt`/`envsubst`.
   - `shell-traps-jobs-arrays-read-mapfile.test.ts` — `trap` (`EXIT`, `ERR` with `set -E`, `RETURN` with `set -T`, `DEBUG` with `shopt -s extdebug`, `trap -p`), background jobs (`&`, `$!`, `wait`, `kill`), `read`, `mapfile`/`readarray`, indexed & associative arrays, parameter expansions (`${var@Q}`, `${var@E}`), `getopts`, and `select` menus.
   - `network-curl-wget-llm-op-workflows.test.ts` — `curl` (`-G --data-urlencode`, `--json`, `--data-binary @file`, `-u`/`--oauth2-bearer`, `-L`, `-w`, URL globs, `--compressed` + ETag `304`, `--retry`), `createOriginAuthorizer`, `wget` (`-O`, `-P`, `--post-data`, `-c`, `-nc`, `-i`), `llm` (`-m`, `-s`, `-o`, `-a` attachments), and `op` (`op read`, `op inject`, `op run` secret masking, `op item`/`document`/`vault`/`account`).
   - `archive-tar-zip-compression-formats.test.ts` — `tar` (`--sort=name`, `-z`/`-j`/`-J`/`-a`, `--strip-components`, `--exclude`, `-X`, `--wildcards`, `--transform`, `--null -T -`, `-O`, `-r`/`-u`/`--delete`/`-A`, `-d`, `-h`, `-p`, `-k`, `--exclude-caches`, `--format=ustar`/`pax`), `zip`/`unzip` (`-r`, `-sf`, `-l`, `-d`, `-p`, `-t`, `-j`, `-x`, `-u`/`-f`/`-d`/`-m`, `-T`, `-n`/`-o`, `-z`, `-s` multi-volume splits), `gzip`/`gunzip`/`zcat`, `bzip2`/`bunzip2`/`bzcat`, and `xz`/`unxz`/`xzcat`.
   - `node-python-safejs-sandboxes.test.ts` — `node` (`nodeCommands` with `SafeJsRuntime` & `NodeRuntimeProvider` / `NODE_PROFILE`: `-e`, `-p`, `--env-file`, `--require`, `--check`, `node:fs/promises`, `Buffer`, timers, capability confinement), `safeJsCommands`, `python`/`python3` (`pythonCommands` with VFS descriptor bridge, streaming stdio, `createPythonExecutorPool`, `inspectPythonCapabilities`), and `playwright-cli` (`createPlaywrightCli` sessions, custom abilities, `--raw`/`--json`, `screenshot`).
   - `filesystem-bridges-s3-webdav-virtual-devices.test.ts` — `S3FileSystem`, `MockS3Client`, `createS3Transport`, `createS3HttpTransport` (SigV4 signing), `WebDavFileSystem` (RFC 4918 `PROPFIND`/`GET`/`PUT`/`MKCOL`/`COPY`/`MOVE`/`DELETE`), `createDeviceFileSystem` (`/dev/null`, `/dev/zero`, `/dev/random`, `/dev/urandom`), `OverlayFileSystem`, `MountFileSystem`, `ReadOnlyFileSystem`, and `df` multi-mount topologies.
   - `docx-pptx-pdf-imagemagick-deep-workflows.test.ts` — `docxCommands` (`createDocxCommand`), `pptxCommands` (`createPptxCommands` conditional atomic publication, `stale-input`, `protectedInputPaths`), `makeSafeJsShellModule`/SafeJS `makeFsModule`, `wkhtmltopdf`, `qpdf`, `pdftk`, `pdfinfo`, `pdftotext`, `pdftoppm`, `pdfimages`, `magick`/`convert`/`identify`, `sips`, `exiftool`, `mmdc`, `unrtf`, and `html-to-markdown`.
   - `shell-builtins-redirections-process-substitution-edge-cases.test.ts` — Parameter transformations (`@Q`, `@E`, `@a`, `@A`, `@K`, `@k`, `@u`, `@U`, `@L`), case modification (`^`, `^^`, `,`, `,,`), substring/pattern slicing, indirect expansion (`!ref`, `!prefix*`), `declare`/`local`/`readonly`/`export` attributes (`-i`, `-l`, `-u`, `-f`, `-F`), namerefs (`declare -n`), `getopts`, `getopt`, `select` menus, `PIPESTATUS`, FD manipulation (`3>&1 1>&2 2>&3`), `set -C` (`noclobber`), `shopt`, `pushd`/`popd`/`dirs`, `hash`/`type`/`command`/`which`, `umask`, `let`/`(( ))`, `source`/`eval`, `dos2unix`/`unix2dos`, and `timeout`.
   - `shell-middleware-plugins-capabilities-command-limits.test.ts` — `Shell.use(middleware)` onion chains, `Shell.register` binary `CommandArguments`, `ShellCommandContext.invoke` (`argv0`, `externalInvocation`, `replaceEnv`), `registerFileSystem`/`createFileSystem`, `predicateIdentity` (`-O`/`-G`), `CommandFamilyLimits`, `ShellSessionHooks` (`beforeExec`/`afterExec`), streaming `ByteSource`/`ByteSink`, `mediaCommands`, `pagerCommands` (`less`/`more`), `timeout -k` worker quota refusal, `ShellLimits`, `Shell.dispose()`, `pr`, `csplit`, `tsort`, `factor`, `iconv`, `file`, `tree`, `column`, and `expr`.
   - `posix-gnu-oracle-differential-parity.test.ts` — Differential parity suite verified against GNU Bash 5.3 across `IFS` splitting, nested quoting, sparse arrays, `case ;& ;;&` fallthrough, C-style arithmetic & base-64 literals, zero-padded brace ranges, `<<-` heredocs, dynamic `local` scoping, `read`/`mapfile`, `[[ =~ ]]` `BASH_REMATCH`, `printf %b %*.*s`, `awk`, `sed`, `tr`, `cut`, `sort`, `uniq`, `join`, `comm`, `paste`, `<(...)`, `find -prune`, and `jq`.

   - `tar-gzip-bzip2-xz-zstd-zip-unzip-sha512sum-archive-integrity-matrix.test.ts` — Multi-format archive & compression roundtrips (`tar`, `gzip`, `bzip2`, `xz`, `zstd`, `zip`, `unzip`) verified with `sha512sum`, `sha256sum`, `md5sum`, and `cksum`.
   - `csvkit-csvcut-csvgrep-csvstat-csvjoin-csvsort-csvsql-xan-tabular-matrix.test.ts` — Full `csvkit` (`in2csv`, `csvcut`, `csvgrep`, `csvsort`, `csvjoin`, `csvstack`, `csvstat`, `csvsql`, `sql2csv`, `csvjson`, `csvlook`), `xan`, `mlr`, and `sqlite3` analytics matrix.
   - `posix-system-env-cal-pathchk-getconf-locale-df-id-uname-less-fd-matrix.test.ts` — POSIX system introspection (`env`, `printenv`, `cal`, `pathchk`, `getconf`, `locale`, `df`, `du`, `id`, `uname`, `less`/`more`, `fd`, `realpath`, `stat`, `mktemp`, `timeout`).
   - `sponge-htmlq-exiftool-jq-yq-rg-structured-media-pipeline-matrix.test.ts` — Zero-dependency `sponge`, `htmlq`, `exiftool`, `jq`, `yq`, `rg`, `xmllint`, `convert`, `sips`, `mmdc`, and `wkhtmltopdf` structured/media pipelines.
   - `git-diff-patch-sed-awk-grep-find-xargs-end-to-end-repo-refactoring.test.ts` — 36-scenario repository refactoring, 3-way merge (`diff3 -m`), `diff -ru`, `patch -R`, `apply_patch`, `sed -i`, `awk`, `rg`, `fd`, and `xargs` release workflows.

2. **Performance Benchmarking & Multi-Run Comparison (`benchmarks/`)**:
   - High-resolution per-exec metrics (`durationMs`, `cpuUserUs`, `cpuSystemUs`, `heapDeltaBytes`, `stdoutBytes`).
   - 26 multi-iteration E2E benchmark workloads (`p50`, `p95`, `p99`, `mean`, `stddev`, `opsPerSec`, geometric mean).
   - Stored baselines across optimization profiles (`ts-baseline-warm-memory-fastpath`, `ts-baseline-overlay-cow-fs`, `ts-baseline-strict-budgets-mount-dev`) and side-by-side comparison tables in `benchmarks/COMPARISON_REPORT.md`.

## Commands

Use `SAFE_BASH_E2E_BACKEND=rust` to run the harness with the Rust/Wasm shell, including tests that supply a filesystem. Side-by-side comparisons select each engine explicitly. Tests that supply a filesystem or install JavaScript commands require a runtime with WebAssembly Promise Integration (on Node 24, pass `--experimental-wasm-jspi`). Set `SAFE_BASH_E2E_FORCE_NATIVE=0` to explicitly allow the TypeScript companion.

```bash
# Run all E2E and benchmark verification tests
npm --workspace=@poe-platform/safe-bash-e2e test

# Run the multi-profile benchmark suite and regenerate benchmarks/COMPARISON_REPORT.md
npm --workspace=@poe-platform/safe-bash-e2e run bench

# Use the real command as the reference for both TypeScript and Rust.
# Check exit status, output, and file effects before comparing timings.
# Put Pandoc 3.11 on PATH; use Node 24+ with Wasm JSPI to include the Git plugin.
npm --workspace=safe-bash-e2e run bench -- --linux-commands --iterations 10 --warmup 2

# Compare any two stored benchmark JSON runs
npm --workspace=@poe-platform/safe-bash-e2e run bench -- --compare benchmarks/ts-baseline-overlay-cow-fs.json benchmarks/ts-baseline-warm-memory-fastpath.json
```
