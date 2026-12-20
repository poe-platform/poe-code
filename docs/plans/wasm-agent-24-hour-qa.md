# Wasm Agent acceptance

Run this plan through https://poe.com/Agent after the matching SafeFS/Safe Bash
release is installed and deployed by `poe-internal/poe`. Local tests and time
spent waiting for deployment do not count toward the requested testing window.

The user shortened the window to 12 hours and requested that the timer start
at 2026-12-19 14:13:37 UTC. The target end is 2026-12-20 02:13:37 UTC.
Use authenticated Chrome; record actual checks and any interruptions separately
from elapsed time.

At the target end, QA was incomplete. No testing was recorded between roughly
22:27 and 02:13 UTC; that gap is not active coverage. The outstanding release,
deployment and live regressions were completed on December 20 after the target.
Elapsed time includes release and CI waits; 12 hours of active or continuous
testing was not established.

## Completion

The scoped rollout and regression checks are complete. Public SafeFS/Safe Bash
1.0.516 was independently qualified from the exact downloaded npm artifacts,
including fresh anonymous npm/Bun consumers and browser/Worker execution.
Poe PR 1484 merged as `400ad3507dd19ef601513670e71d1fc709135273` with all five
pins at 1.0.516. Production run `50578749031` deployed that revision and passed
readiness at 2026-12-20 05:12:54 UTC. The deployed shell digest was
`sha256:2aebc6897c3dfa8021595109c2b4238802425c0ce8a921a9b9a7b8c12ba735db`.

The affected consumer checks passed: 4,765 tests, 952 database-dependent local
skips, types, lint, image builds, 20 sealed tests and the separate delayed
Writer regression. Production CI also passed its database-backed checks.

The final live checks on 1.0.516 used the original fixtures and one attempt per
command, followed by separate artifact reads and independent download checks:

- Python RGB conversion: exit 0, empty stderr, 20.215 seconds; all 749,700 bytes
  match the reference hash and the source is unchanged.
- jq Unicode pretty output: exit 0 in 2.103 seconds; the exact 8,233-byte output
  matches every original value and type. A 1,000-record result, unbuffered pipe,
  parse-error flush and recovery also passed.
- ImageMagick verbose identify: exit 0 in 6.618 seconds, complete 4,957-byte
  report. All 35 histogram pixels match the source. The 86,016-byte RGB stdout
  case, missing-input failure and recovery passed with exact bytes.

Earlier deployed regressions for PNG pipes and filesystem identity, SoX
buffering/error exits/stdin detection, Poppler trailer sizes, OCR language
loading, font rendering, FFprobe and QPDF stdout all passed their live rechecks.
Cancellation/recovery, persistence across calls, binary pipes, media playback
and bounded concurrent workloads were inspected in the browser. Detailed UTC
actions, failures and verification evidence are in `out/agent-browser/qa-log.md`.

Coverage limits remain explicit: SQLite and Graphviz were unavailable in the
Agent command registry before and after migration; their installed-package
checks do not count as live Agent coverage. SoX MP3 support is absent from its
upstream build. OCR recognition/layout differences remain recorded. The earlier
isolated resize timeout has no established cause, although its exact retest
passed. The original Python EBADF was intermittent; the sealed overlay race
was deterministically reproduced and fixed, but the Python failure's exact
origin was not proven. No speculative fixes were made for these observations.

## Prerequisites

- Verify the published artifact, consumer pins, merged Poe revision and deployed
  service version. Confirm jq, SoX, QPDF, Poppler, FFmpeg and ImageMagick identify
  their upstream versions. Keep the custom Graphviz implementation.
- Use the authenticated Chrome browser. Run for at least 12 elapsed hours with repeated active
  checks; record interruptions separately.
- Store temporary downloads and screenshots under `out/`; delete them after
  inspection. Do not send private workspace content to the test conversations.

## Browser checks

1. Ask Agent to create JSON containing Unicode, query and transform it with jq,
   use a jq module and redirected output, then inspect the resulting file.
2. Generate short audio with SoX. Trim, mix, resample and inspect it with soxi.
   Download and play the audio; inspect a spectrogram screenshot.
3. Generate a small PDF, add and extract pages, stamp with QPDF, then render and
   extract text with Poppler. Check page counts, Unicode, passwords, attachments,
   image dimensions and the downloaded PDF visually.
4. Generate and transcode a short video with FFmpeg. Inspect streams with
   ffprobe, download and play it, and compare extracted frames.
5. Resize, compose and convert images with ImageMagick, including PDF input.
   View the results and verify transparency, dimensions and colors.
6. If the consumer exposes SQLite, create and reopen databases across shell calls.
   Verify writes persist, rollback works, and requesting WAL leaves no WAL/SHM files.
   Live checks found sqlite/sqlite3/csvsql/sql2csv unavailable in this Agent registry;
   keep package-level SQLite qualification separate and do not count substitutes.
7. If exposed, render a Graphviz diagram with the custom implementation. Live
   checks found graphviz/dot unavailable, also absent before the migration. Record
   this coverage limit without expanding the production command registry for QA.
8. Combine commands using binary pipes, redirection, substitutions, relative
   paths, Unicode filenames, and files created in earlier Agent messages.
9. Exercise missing/corrupt inputs, bounded output, cancellation and recovery.
   Confirm the next normal command works and unrelated files remain intact.
10. Repeat mixed workloads in fresh and existing conversations throughout the
    full period. Include concurrent independent tasks and larger bounded media
    files. Inspect tool output and downloaded artifacts, not just Agent prose.

Record each check's UTC time, conversation link, requested operation, observed
result and any reproduction. Fix and deploy confirmed defects, then rerun the
affected checks and their neighboring workflows. Finish only after the complete
12-hour period and resolution of all confirmed failures.

## Deployment regressions

After verifying the deployed revision contains public Safe Bash 1.0.501, repeat
the failures found during this acceptance run through Agent:

- ImageMagick: file input, redirected input, `cat` and producer PNG pipes over
  the remote workspace, histogram output, unchanged sources and scratch cleanup.
- SoX: default-buffer generation and normalization of 100 seconds of stereo
  48 kHz audio, exact frame counts and peak, plus a bounded processing failure
  that must return nonzero and recover without reporting partial output as success.
  Check automatic WAV/AIFF/FLAC stdin detection as well as explicit formats.
- Poppler: `pdfseparate` and `pdfunite` on the uploaded Unicode PDF, including
  a one-input union. Check each result with QPDF, confirm trailer Size covers
  its object numbers, and compare text and rendered pages.
- OCR: both `eng+ell` and `ell+eng`, hosted language listing, and OCRmyPDF with
  bundled English as a secondary language. Preserve recognition mismatches;
  successful model loading does not imply exact OCR.
- Recheck the previously interrupted 420×595 PNG-to-raw-RGB operation with a
  bounded timeout and verify exact bytes. The earlier interruption has no
  established cause and must not be counted as a pass.

After the separate font-cache release reaches production, time the original
single-glyph render with the same uploaded DejaVuSans font and dimensions.
Compare the three-line multilingual render's pixels and source font hash with
the original. Keep local read-count measurements separate from live timings.

After the separate FFprobe buffering release reaches production, repeat full
JSON frame/stream/format output for the four-frame FFV1 fixture under the original
30-second bound. Verify all fields, frame counts and timestamps, then check a
60-frame fixture, piped input, failed-input output and recovery. Narrower probes
do not clear the full-output timeout.

After the separate QPDF stdout release reaches production, repeat the full
`qpdf --json strip.pdf` export in the fresh RGB/PDF conversation under 30 seconds.
Parse the complete JSON, verify page and image references, and preserve the
source hash. The original export timed out after 30.599 seconds with 1,752 bytes;
the successful page-count recovery does not clear that failure. Check a report
larger than 64 KiB and binary PDF stdout as neighboring cases.

After the separate jq stdout release reaches production, repeat the 100-record
Unicode `jq . input.json > pretty.json` export under 30 seconds. Compare every
value and type with the source and verify its hash. The original timed out after
30.823 seconds with 1,379 partial bytes; the successful length query is recovery
only. Check a larger result and explicit `--unbuffered` output separately.

After the separate ImageMagick stdout release reaches production, repeat
`magick identify -verbose source.png` on the 7×5 geometry fixture under 30
seconds. The original timed out after 30.600 seconds with 2,551 partial bytes.
Verify the complete report, unchanged source and exact raw RGB output across
the 64 KiB buffer boundary; the short dimension query is recovery only.

After the SafeFS overlay retirement fix reaches production, rerun the original
Python subprocess RGB conversion with its original working directory and a new
relative output filename. Require exit 0, empty stderr, the exact 749700-byte
reference output and unchanged source. The clean pre-deployment baseline does
not verify this fix: retain the original EBADF and deterministic delayed sealed
reproduction as the failure evidence. Exercise the embedded Writer preview in
the consumer's sealed runtime using the exact published package too.
