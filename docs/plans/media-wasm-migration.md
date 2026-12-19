# FFmpeg and ImageMagick Wasm migration

Replace Safe Bash's media command implementations with upstream WebAssembly
engines in `safe-bash-command-ffmpeg-wasm` and
`safe-bash-command-imagemagick-wasm`. Keep the existing shell command names and
publish each package before updating Safe Bash's pinned dependencies.

## Delivery, 2026-12-19

SafeFS and Safe Bash 1.0.461 are published. Release run 50421071132 passed,
and the anonymously downloaded Safe Bash archive matches the SHA-512 of the
exact archive tested in fresh npm and Bun consumers. FFmpeg Wasm 0.0.5,
ImageMagick Wasm 0.0.8 and shared runtime 0.0.6 are the selected media packages.

The ECS integration merged through https://github.com/poe-internal/poe/pull/1476
as ce9f54070a652871c73cd9b9720d3479506482f9. Its three manifests and Bun lockfile
use public 1.0.461 pins, including the SafeFS peer. Public installation, package
source receipts, lockfile integrity and scoped lint passed after replacing the
temporary archive pins. The published bytes match the fully tested archive.
Required CI passed on the final PR revision, 53c0616. Follow-up checks fixed a
Node/DOM URL base type mismatch and updated attachment and LLM stream fixtures
to match the published command contracts; all 44 affected tests passed locally.
Production workflow 50431815275 has started its checks for the merge commit.
Deployment is not yet verified.

## Deployment and acceptance

The consumer is `poe-internal/poe`'s ECS agent service, running Bun 1.4.2. Its
current default tool task has one vCPU and 2 GiB RAM; the shell process has a
768 MiB allowance. These are measurement baselines and may change based on
results. Cloudflare compatibility is not a requirement for this migration.

The shell's kernel sandbox denies host file opens after startup. Runtime assets
must preload before sealing, and command execution must use the supplied SafeFS
filesystem. Worker cancellation must retire execution and drain admitted file
operations. Bound Wasm linear memory separately from JavaScript heap memory.

## Work

1. Qualify reproducible upstream builds, command entrypoints, codecs, image
   precision, delegates and licenses. Establish failing behavioral tests before
   adding command implementations.
2. Implement the two command packages using retained, bounded filesystem I/O,
   binary stdin/stdout, exit statuses, cancellation and memory accounting.
   Reuse existing SafeFS handle ownership and output accounting.
3. Run equivalent Node and Bun workloads against current published commands
   and the Wasm packages. Measure cold and warm elapsed time, peak process RSS,
   Wasm memory, concurrent invocations, cancellation and repeated-run cleanup.
   Include image resize/composition and audio/video encode/filter/decode.
4. Publish qualified packages and update Safe Bash adapters, pins, admission
   metadata and lockfiles. Run package and installed-consumer checks, publish
   Safe Bash, and verify the downloaded public artifact.
5. Update the ECS consumer's pins and asset preload through its normal PR flow,
   with a bundled Bun sandbox check. Adjust capacity only from measured needs.

Keep transient build inputs and measurements under `out/media-wasm-migration`
and remove them when no longer needed. Keep final build recipes and relevant
behavior tests in their owning packages.

## Qualification, 2026-12-18

The shared executor and FFmpeg 8.0.1 packages have published initial versions.
Follow-up publications include strict limit validation and FFmpeg font/subtitle support. ImageMagick
7.1.2-38 Q16 HDRI includes linked Ghostscript 10.08.1 for PDF input, libxml2
for SVG, and OpenEXR. Eleven ImageMagick behavior checks pass, including PDF
page selection/density, codecs, binary streams, cancellation, and memory limits.
The bundled native runtime includes AGPLv3 Ghostscript; FFmpeg/x264 is GPLv2+.

Local Linux measurements pinned each fresh process to one CPU on a shared host.
Each case ran once cold and three more times; warm values below are medians.
The baselines were published FFmpeg 0.0.54 and ImageMagick 0.0.83. These are
workload measurements, not universal bounds or deployed ECS measurements.

| Bun 1.4.2 workload | Current warm | Wasm warm | Current peak RSS | Wasm peak RSS |
| --- | ---: | ---: | ---: | ---: |
| 2048² PPM → 512² PNG, resize + blur | 4387 ms | 663 ms | 516 MiB | 361 MiB |
| Two concurrent image conversions | 8462 ms | 823 ms | 570 MiB | 411 MiB |
| 60 frames, 640×360 → 320×180 H.264 | 1095 ms | 596 ms | 603 MiB | 370 MiB |
| Two concurrent video conversions | 2394 ms | 1185 ms | 1058 MiB | 508 MiB |
| One letter PDF page at 144 dpi | 347 ms | 874 ms | 340 MiB | 313 MiB |

Outputs were checked for dimensions and, for video, all 60 decoded frames after
the timing/memory snapshot. Twenty further Bun invocations left image RSS in
the 179–227 MiB range and video RSS in the 231–336 MiB range.
These samples fluctuate without monotonic growth; they do not prove absence of leaks. Invocation memory
reservations and file handles are released on success, failure and cancellation.
PDF rendering is slower on this small workload and is retained for compatibility.

Image, H.264, PDF writing and PDF rendering passed inside the consumer's kernel
sandbox using a Bun bytecode bundle, preloaded assets, an empty environment,
and a nondumpable parent. The final published Safe Bash consumer bundle still
needs its own validation before delivery.


## Existing implementation cross-run

The original command tests are being run against the Wasm command factories.
Adapters translate the old CLI-helper I/O contract; original pixel, byte,
metadata, diagnostic and exit-code assertions remain unchanged. Synchronous
ImageMagick helper calls inside already-async functions are awaited when run
against Wasm. Tests requiring internal implementation APIs or mocks are excluded.
This checks behavior, not synchronous API compatibility.

Selected files: 2,004 FFmpeg, 54 FFprobe, and 4,000 ImageMagick (481 asynchronous
helper/factory files plus 3,519 adapted synchronous-helper files). Excluded:
715 FFmpeg, 250 FFprobe and 253 ImageMagick files requiring implementation
helpers, mocks or synchronous call patterns not adapted by this audit. Earlier
ImageMagick totals were invalidated by adapter errors involving file-map keys,
binary/text output, retained stdin, output sinks, input budgets and cleanup.
The corrected adapter has direct checks for those contracts.

The completed FFmpeg run reports 51,846 tests: 37,814 passed and 14,032 failed.
Its failure diagnostics include 6,165 assertions that first fail on differing
nonzero exit statuses, 53 timeouts, and one unavailable implementation helper.
Those categories are triage aids, not proof that all other behavior matches.
This run used the frozen shared runtime 0.0.3; the 94 files containing limit
options were rerun with 0.0.5: 1,229 passed and 2,633 failed (3,862 runner
tests, including the filesystem helper). Of these failures, 2,262 reject old
limit names: maxDurationSeconds (1,406), maxMemoryBytes (611),
maxSamplesPerTrack (182), maxFrames (58), maxPixelsPerFrame (5).
This overlapping rerun is reported separately from the full-run totals.

The 481-file asynchronous ImageMagick selection completed 10,955 tests:
9,453 passed, 1,487 failed and 15 skipped. The 3,519-file selection that awaits
synchronous helpers reported 40,526 passes and 8,798 failures. Ten files could
not initially load fixtures; their corrected-path rerun added 205 passes and
55 failures, with no remaining file-load failures. Combined ImageMagick results:
60,539 tests, 50,184 passed, 10,340 failed, 15 skipped. Both image selections use
shared runtime 0.0.5. The broad totals precede the English catalog fix.

FFprobe completed 482 tests: 339 passed and 143 failed. Failures include extra
upstream metadata, stream consumption differences, invalid-input output behavior,
read-interval behavior and unsupported DASH input. These have not all been
classified as regressions. Fixtures reference several upstream versions; the
Wasm runtime uses FFmpeg 8.0.1. Do not treat exact diagnostics or platform-specific
errno values as proof of missing functionality.

A native FFmpeg 8.0.1 comparison reproduced four FFprobe cases with identical
stdout and exit status: seeking past AIFF EOF, an invalid stream selector, an
empty UTF-8 replacement, and a valid replacement. Stderr still contains platform
errno wording and process addresses. This confirms those sampled differences
are upstream behavior, not a Wasm I/O defect; it does not classify every failure.

The cross-run also found a missing ImageMagick English message catalog. The
catalog fix is on remote main at 971213ba0584e36e5e87db66c14b67bfef15c81b;
all 11 owning-package tests and lint pass locally. Version 0.0.7 was published
and its downloaded artifact passed all 11 tests on Node and Bun.
The broad cross-run totals precede this diagnostics-only fix. A focused rerun
of three diagnostic suites has 75 passes and 79 failures, with original
assertions preserved; upstream wording and source locations still differ.

The downloaded FFmpeg Wasm 0.0.4 artifact passed all seven package behavior tests
on Node 26.15.0 and Bun 1.4.2, including text/subtitles, encode/decode, cancellation
and resource release. This does not replace the aggregate public-install gate.

The user selected upstream Wasm behavior as authoritative. Direct URL loading
uses curl followed by a virtual-file FFmpeg/FFprobe invocation. The Safe Bash
default switch and ECS consumer update are proceeding through exact published-
artifact checks. Concrete gaps include missing DASH demuxing and XWD coding;
upstream also rejects the old morphology shorthand and reserved-variable FX
assignments. No deployment has occurred.

Across the three full selections, 112,867 runner tests completed: 88,337 passed,
24,515 failed and 15 skipped. These are strict assertion results, not a count of
confirmed regressions against a freshly rerun original-backend baseline. The
first runtime change and its limit API require migration work before claiming
that the Wasm packages are drop-in replacements.


## ECS review qualification

The consumer review found a missing `media` copy in the production image build,
eager compilation of all three engines before every shell call, and a 256 MiB
FFmpeg ceiling that fails a one-second 720p RGB test source with default x264.
The production copy is prepared. Runtime 0.0.6 is published; the revised engine
sources load assets before sealing but compile only the engine first invoked.
FFmpeg defaults to a 512 MiB linear-memory ceiling; FFprobe and ImageMagick keep
256 MiB defaults. All accept explicit whole-page limits up to 512 MiB.

The revised leaf checks pass on Node 26 and Bun 1.4.2: eight FFmpeg tests and
twelve ImageMagick tests, including zero compilation during preload and the
previously failing one-second 720p encode. A one-CPU Bun probe using the consumer's
real seccomp seal, `--smol`, disabled OMG JIT, and a nondumpable parent loaded
all assets in 21 ms with about 100 MiB RSS. Image conversion, default 720p H.264,
and PDF generation/rasterization completed, peaking at 594 MiB RSS and 24 threads.
A 1080p `ultrafast` encode also completed, peaking at 583 MiB and 23 threads.
These probes contain the media engines; the full published `shell-host` still
needs validation against its 768 MiB / 256-thread watchdog before consumer delivery.

Safe Bash's 117-file targeted regression run and 35 release tests pass. The
maintained full typecheck now passes, along with 99 targeted fixture tests.
FFmpeg 0.0.5 and ImageMagick 0.0.8 are published. Their downloaded artifacts
passed all eight / twelve owning-package tests on both Node and Bun. The selected
shared runtime remains the qualified 0.0.6; later browser work is separate.

The selected aggregate build/lint and full typecheck pass, including 18 public
consumer groups. Sixty focused checks and all 35 release checks pass. The prepared
200.4 MiB public tarball contains the runtime Wasm/CJS files and third-party
licenses, with leaf source/tests excluded. Separate fresh anonymous npm and Bun
consumers installed that exact archive using public npm only and passed the
installed fixture, including FFmpeg/FFprobe binary pipes and PDF rendering.
The coordinated public release and ECS consumer qualification are pending.

The post-review Bun rerun used the same one-CPU workloads, one cold run and
three warm runs. Fresh process peak RSS includes the cold run:

| Revised workload | Cold | Warm median | Peak RSS |
| --- | ---: | ---: | ---: |
| Image resize/blur | 838 ms | 233 ms | 388.4 MiB |
| Image resize/blur (two concurrent) | 1258 ms | 444 ms | 447.9 MiB |
| H.264 downscale | 1062 ms | 494 ms | 361.3 MiB |
| H.264 downscale (two concurrent) | 1790 ms | 972 ms | 532.9 MiB |

Earlier baseline measurements above were taken at a different time on this
shared host. These timings are samples, not a service latency guarantee.

A one-second 1080p 4:2:0 `testsrc2` encode with default x264 settings also passed
inside the sealed leaf probe (679 MiB peak RSS, 23 threads). The corresponding
RGB `testsrc` encode uses 4:4:4 output by default and failed with x264 allocation
error / exit 187 at the 512 MiB Wasm cap (771 MiB peak RSS). The same RGB source
succeeded with `ultrafast` as noted above. Resolution alone does not determine
memory use; the final full-host check must include the ordinary 4:2:0 case.

The compiled ECS shell-host checks now cover the real seccomp process boundary.
With the original 768 MiB RSS watchdog, default 1080p RGB encoding hit the process
kill. At 1024 MiB, default 1080p YUV encoding succeeds (693 MiB peak, 8.89 s on
one CPU), while the RGB case reaches FFmpeg's bounded x264 allocation error
(exit 187, 792 MiB peak). PDF rasterization succeeds (443 MiB, 1.53 s).
The consumer keeps existing cooperative memory settings: introducing a finite
640 MiB shell budget unnecessarily rejected ordinary pipelines and document work.
FFmpeg-to-FFmpeg pipes, curl download followed by probing, and PDF round trips
pass in the prepared consumer.

Production queue data rules out a one-slot fleet capped at 50 tasks. The last-week
query returned 674 available 15-minute maximum samples, with peaks of 51 in-flight
and 19 visible tool jobs; coverage was incomplete. The prepared configuration
uses two vCPUs / 8 GiB per tool task and four local slots, retaining 16 for remote
Fargate dispatch and the 50-task fleet cap. This provides eight warm slots and
200 fleet slots; the 0.5 scaling target saturates at 100 jobs. Four concurrent
compiled hosts running default 1080p YUV encoding and probing on two CPUs all
succeeded in 18.2 s, with combined peak RSS of 2825 MiB including the test parent
and at most 694 MiB per host. This excludes Python children and the production
trusted worker. All 38 Terraform checks pass. The independent sizing review found
no blocker; fewer warm slots and increased per-task cost remain explicit tradeoffs.

Public npm rejected the initial Wasm aggregate with E413 despite passing fresh
installed-consumer checks. Packaging now shares identical spreadsheet font strings
and compresses the prepared tar stream with libdeflate, preserving the runtime
files and independent font tables. The actual failed 1.0.457 artifact was repacked
to 190.82 MiB; separate fresh anonymous npm and Bun consumers passed media/PDF/OCR
startup, font-table equality and spreadsheet PDF export. Packaging regression
checks pass (109 finalizer checks and seven font-sharing checks). The corrected
provenance publication and final public consumer pins remain pending.

The corrected 1.0.461 upload was accepted by npm. Its exact archive is
200,098,497 bytes and passed CI's fresh credential-free npm/Bun installation and
runtime checks. Public receipts and the downloaded archive hash are verified.

The ECS consumer was qualified against that exact uploaded archive and SafeFS
1.0.461: 57 sandbox/media/host-limit tests, 17 Fargate image-layout/task tests,
161 worker tests, service type checking, scoped lint, and 38 Terraform tests pass.
The filesystem suites pass 1,147 tests; 198 database-dependent checks are skipped
locally and remain for the configured CI database environment. A final two-CPU,
four-host 1080p YUV run passes in 18.3 s, peaking at 2807 MiB combined RSS including
the test parent, 697 MiB per host and 101 combined threads. The consumer now
uses public registry pins in PR 1476. No deployment is claimed yet.
