# Same bzip2 bytes across decoder implementations — interim

Each route decodes identical libbz2 level-9 streams into the original repetitive or pseudorandom bytes at 64 KiB, 1 MiB and 16 MiB. Every output byte is checked after the measured process exits. Encoding, fixture construction and external validation are outside the measurement; decoding, collecting and writing output are included.

Cells show **kernel whole-process peak RSS range in MiB / median user + system CPU seconds (successful cold processes / attempts)**. Cold means a fresh process, not a cleared OS cache. Ten trials are planned per qualified cell; fewer are provisional. Import/help and malformed-input diagnostics are excluded.

## Repetitive bytes

| Implementation / host | 64 KiB decoded | 1 MiB decoded | 16 MiB decoded |
|---|---:|---:|---:|
| Native libbz2 · CPython | 14.3–14.5 / 0.0302 (10/10) | 19.4–19.6 / 0.0352 (10/10) | 49.4–49.6 / 0.0849 (10/10) |
| Published bzip2 · WASM + SafeFS · node | 106.1–109.1 / 0.1751 (10/10) | 108.8–111.5 / 0.1867 (10/10) | 138.9–143.5 / 0.2872 (10/10) |
| Foxglove libbz2 · WASM default · node | 68.8–70.1 / 0.0542 (10/10) | 72.2–73.5 / 0.0613 (10/10) | 95.7–101.2 / 0.1549 (10/10) |
| Foxglove libbz2 · WASM small · node | 68.4–69.3 / 0.0548 (10/10) | 70.5–72.3 / 0.0901 (10/10) | 96.6–98.9 / 0.6011 (10/10) |
| seek-bzip · JavaScript dynamic size · node | 58.0–60.5 / 0.0405 (10/10) | 67.9–70.4 / 0.0838 (10/10) | 119.7–122.9 / 0.2640 (10/10) |
| seek-bzip · JavaScript known size · node | 57.9–59.2 / 0.0350 (10/10) | 65.7–67.5 / 0.0743 (10/10) | 120.9–123.7 / 0.2467 (10/10) |
| bzip2-wasm · original WASM API · node | 64.9–66.3 / 0.0484 (10/10) | 70.1–72.0 / 0.0572 (10/10) | 94.9–97.2 / 0.1339 (10/10) |
| Published bzip2 · WASM + SafeFS · bun | 88.2–92.9 / 0.1339 (10/10) | 89.3–98.1 / 0.1482 (10/10) | 123.1–130.6 / 0.2649 (10/10) |
| Foxglove libbz2 · WASM default · bun | 57.8–60.3 / 0.0522 (10/10) | 62.4–65.2 / 0.0622 (10/10) | 87.7–103.3 / 0.1659 (10/10) |
| Foxglove libbz2 · WASM small · bun | 57.8–60.7 / 0.0544 (10/10) | 63.0–75.2 / 0.1229 (10/10) | 83.1–94.2 / 0.4393 (10/10) |
| seek-bzip · JavaScript dynamic size · bun | 39.0–39.6 / 0.0221 (10/10) | 48.5–52.7 / 0.0568 (10/10) | 122.1–134.1 / 0.3154 (10/10) |
| seek-bzip · JavaScript known size · bun | 38.9–39.2 / 0.0214 (10/10) | 48.4–52.0 / 0.0536 (10/10) | 116.8–127.7 / 0.2878 (10/10) |
| bzip2-wasm · original WASM API · bun | 54.0–58.1 / 0.0518 (10/10) | 60.1–64.9 / 0.0647 (10/10) | 81.4–94.8 / 0.1275 (10/10) |

## Pseudorandom bytes

| Implementation / host | 64 KiB decoded | 1 MiB decoded | 16 MiB decoded |
|---|---:|---:|---:|
| Native libbz2 · CPython | 14.4–14.6 / 0.0317 (10/10) | 20.4–20.6 / 0.0761 (10/10) | 65.3–65.7 / 0.7559 (10/10) |
| Published bzip2 · WASM + SafeFS · node | 107.5–110.1 / 0.1783 (10/10) | 107.4–110.6 / 0.2335 (10/10) | 181.3–207.9 / 1.0776 (10/10) |
| Foxglove libbz2 · WASM default · node | 68.4–69.6 / 0.0560 (10/10) | 71.8–73.4 / 0.1225 (10/10) | 128.2–132.7 / 1.0600 (10/10) |
| Foxglove libbz2 · WASM small · node | 68.6–69.8 / 0.0592 (10/10) | 70.5–73.4 / 0.1489 (10/10) | 132.2–133.1 / 1.5087 (10/10) |
| seek-bzip · JavaScript dynamic size · node | 59.9–60.8 / 0.0564 (10/10) | 67.3–72.0 / 0.1828 (10/10) | 140.4–143.8 / 1.7152 (10/10) |
| seek-bzip · JavaScript known size · node | 58.7–59.8 / 0.0483 (10/10) | 66.1–68.4 / 0.1633 (10/10) | 131.8–133.8 / 1.6571 (10/10) |
| bzip2-wasm · original WASM API · node | 64.9–66.8 / 0.0520 (10/10) | 67.5–69.3 / 0.1138 (10/10) | Qualification failed; no cost |
| Published bzip2 · WASM + SafeFS · bun | 86.8–95.9 / 0.1387 (10/10) | 94.2–101.7 / 0.2203 (10/10) | 174.7–203.1 / 1.0244 (10/10) |
| Foxglove libbz2 · WASM default · bun | 58.1–61.6 / 0.0571 (10/10) | 66.8–76.2 / 0.1490 (10/10) | 117.2–127.1 / 0.8380 (10/10) |
| Foxglove libbz2 · WASM small · bun | 57.8–60.5 / 0.0583 (10/10) | 69.4–73.2 / 0.1660 (10/10) | 117.1–124.5 / 1.1371 (10/10) |
| seek-bzip · JavaScript dynamic size · bun | 44.0–46.6 / 0.0464 (10/10) | 51.6–66.7 / 0.1398 (10/10) | 126.9–156.1 / 1.3635 (10/10) |
| seek-bzip · JavaScript known size · bun | 44.5–45.9 / 0.0457 (10/10) | 49.6–68.9 / 0.1333 (10/10) | 140.4–158.5 / 1.3595 (10/10) |
| bzip2-wasm · original WASM API · bun | 54.9–59.2 / 0.0543 (10/10) | 54.9–64.7 / 0.1226 (10/10) | Qualification failed; no cost |

Native libbz2 is hosted by CPython, including interpreter startup. It is not a standalone native C executable or a Node addon. The published command copies input into SafeFS and includes command limits/accounting. The direct candidates omit a future bounded command integration. All are synchronous decode paths except where the published command supplies its own execution machinery. No cancellation or hard memory enforcement is inferred from this audit’s external watchdog.

Foxglove default and small are two configurations of the same WASM artifact. The small option selects libbz2’s smaller workspace algorithm. Foxglove, the legacy WASM API and known-size JavaScript receive the independently known output size; native Python, published and dynamic JavaScript discover it. This configuration difference is part of the comparison. A correct-sized destination does not establish behavior when its size is wrong.

API initialization is awaited before the engine-ready marker. The published command can lazily initialize its codec during execute. Whole-process costs include both boundaries; first-call markers do not isolate equal setup work. The audit applies an external 180-second cold / 600-second repeated deadline and sampled 4 GiB stop. The published command also receives a 90-second signal.

## Repeated use

Each medium-input row contains up to three independent twenty-call processes. Every call output is byte-checked. Peak RSS is the high-water mark of an entire process, not twenty independent samples. Later-call CPU excludes output-file writing. Final RSS is observed after about 250 ms idle with input/module references retained; this is not a leak or forced-GC experiment. Observed main-thread WASM capacity is separate from physical RSS.

| Implementation / host / input | Processes | Process peak MiB | Total CPU s | First call CPU s | Later call median CPU s | Final RSS MiB | Observed main WASM MiB |
|---|---:|---:|---:|---:|---:|---:|---:|
| Native libbz2 · CPython / text | 3/3 | 19.3711–19.5312 | 0.0876–0.0915 | 0.0039–0.0040 | 0.0026–0.0027 | 19.5312–19.6562 | Not applicable |
| Native libbz2 · CPython / random | 3/3 | 20.3867–20.5625 | 0.8812–0.9293 | 0.0443–0.0491 | 0.0421–0.0429 | 20.5547–20.7070 | Not applicable |
| Published bzip2 · WASM + SafeFS · node / text | 3/3 | 185.4570–193.1211 | 0.3721–0.3895 | 0.0675–0.0738 | 0.0076–0.0079 | 138.5117–139.9727 | 75.0000–79.6875 |
| Published bzip2 · WASM + SafeFS · node / random | 3/3 | 147.2383–172.1094 | 1.4103–1.4311 | 0.1061–0.1244 | 0.0559–0.0594 | 132.7109–136.5664 | 28.1250–56.2500 |
| Foxglove libbz2 · WASM default · node / text | 3/3 | 83.6797–85.6992 | 0.1329–0.1381 | 0.0145–0.0189 | 0.0033–0.0033 | 83.6797–85.6992 | 5.5625–5.5625 |
| Foxglove libbz2 · WASM default · node / random | 3/3 | 86.0508–88.9023 | 1.0235–1.0740 | 0.0812–0.0904 | 0.0467–0.0471 | 85.9258–88.9023 | 6.5625–6.5625 |
| Foxglove libbz2 · WASM small · node / text | 3/3 | 82.6172–86.9297 | 0.4560–0.4915 | 0.0544–0.0610 | 0.0189–0.0202 | 68.0586–82.8242 | 4.6250–4.6250 |
| Foxglove libbz2 · WASM small · node / random | 3/3 | 87.3164–89.2070 | 1.3497–1.3686 | 0.1107–0.1231 | 0.0624–0.0627 | 87.3164–89.2070 | 5.8125–5.8125 |
| seek-bzip · JavaScript dynamic size · node / text | 3/3 | 135.6875–136.0703 | 0.3394–0.3668 | 0.0418–0.0460 | 0.0093–0.0106 | 135.5625–135.8203 | 0.0000–0.0000 |
| seek-bzip · JavaScript dynamic size · node / random | 3/3 | 133.0039–139.5078 | 1.8908–1.9272 | 0.1490–0.1699 | 0.0846–0.0850 | 133.0039–139.5078 | 0.0000–0.0000 |
| seek-bzip · JavaScript known size · node / text | 3/3 | 127.1758–141.7852 | 0.3042–0.3158 | 0.0387–0.0401 | 0.0085–0.0087 | 127.1758–141.7852 | 0.0000–0.0000 |
| seek-bzip · JavaScript known size · node / random | 3/3 | 134.8750–135.6055 | 1.8439–1.8663 | 0.1275–0.1356 | 0.0837–0.0850 | 134.8750–135.6055 | 0.0000–0.0000 |
| bzip2-wasm · original WASM API · node / text | 3/3 | 82.6172–84.0156 | 0.1244–0.1397 | 0.0177–0.0225 | 0.0031–0.0033 | 82.6172–84.0156 | 16.0000–16.0000 |
| bzip2-wasm · original WASM API · node / random | 3/3 | 83.0117–85.8906 | 0.9385–0.9793 | 0.0789–0.0875 | 0.0427–0.0438 | 82.8594–85.8906 | 16.0000–16.0000 |
| Published bzip2 · WASM + SafeFS · bun / text | 3/3 | 184.7227–189.3867 | 0.4939–0.5317 | 0.0621–0.0706 | 0.0149–0.0170 | 173.4297–180.1289 | 89.0625–93.7500 |
| Published bzip2 · WASM + SafeFS · bun / random | 3/3 | 178.7773–183.4336 | 1.5112–1.5914 | 0.1436–0.1493 | 0.0642–0.0667 | 170.9453–180.7227 | 89.0625–93.7500 |
| Foxglove libbz2 · WASM default · bun / text | 3/3 | 72.3008–77.0273 | 0.1376–0.1669 | 0.0217–0.0266 | 0.0031–0.0033 | 72.3008–76.8867 | 5.5625–5.5625 |
| Foxglove libbz2 · WASM default · bun / random | 3/3 | 73.9141–85.7383 | 0.9887–1.0564 | 0.1236–0.1480 | 0.0432–0.0447 | 67.6445–70.9609 | 6.5625–6.5625 |
| Foxglove libbz2 · WASM small · bun / text | 3/3 | 79.4609–86.4766 | 0.5082–0.5366 | 0.0880–0.0911 | 0.0195–0.0207 | 79.4609–86.4766 | 4.6250–4.6250 |
| Foxglove libbz2 · WASM small · bun / random | 3/3 | 66.0391–67.2109 | 1.3311–1.3538 | 0.1402–0.1554 | 0.0603–0.0606 | 62.7539–66.6289 | 5.8125–5.8125 |
| seek-bzip · JavaScript dynamic size · bun / text | 3/3 | 83.6172–92.4531 | 0.4678–0.4707 | 0.0410–0.0419 | 0.0135–0.0199 | 67.2930–71.3750 | 0.0000–0.0000 |
| seek-bzip · JavaScript dynamic size · bun / random | 3/3 | 81.7344–84.4414 | 1.9397–2.1521 | 0.1329–0.1523 | 0.0754–0.0786 | 57.6445–62.4609 | 0.0000–0.0000 |
| seek-bzip · JavaScript known size · bun / text | 3/3 | 76.6680–91.9258 | 0.3572–0.4215 | 0.0386–0.0474 | 0.0103–0.0188 | 51.1367–54.0625 | 0.0000–0.0000 |
| seek-bzip · JavaScript known size · bun / random | 3/3 | 71.1094–76.5352 | 1.9388–1.9509 | 0.1128–0.1196 | 0.0768–0.0773 | 54.6914–65.1133 | 0.0000–0.0000 |
| bzip2-wasm · original WASM API · bun / text | 3/3 | 65.1055–69.5391 | 0.1354–0.1437 | 0.0261–0.0332 | 0.0032–0.0034 | 62.0312–66.9922 | 16.0000–16.0000 |
| bzip2-wasm · original WASM API · bun / random | 3/3 | 62.6836–69.6016 | 0.9836–1.0031 | 0.1029–0.1190 | 0.0438–0.0444 | 51.4727–69.2812 | 16.0000–16.0000 |

## Qualification and artifacts

The existing published bzip2 command already uses an embedded WASM codec. These are alternate implementations/APIs, not a missing bzip2 capability. The three candidate artifacts and their source recipes are pinned; their published binaries were not rebuilt. The unchanged legacy loader is tested as published. No wrapper correction is silently applied to make its results pass.

Separate boundary work tests CRC corruption, truncation, concatenated streams, trailing bytes, destination-size errors and byte-exact recovery. A single-stream cost does not imply full-stream or malformed-input equivalence. These observations are kept outside the successful peak/CPU cells. See the [boundary and allocation diagnostics](BZIP2-QUALIFICATION-CURRENT.md).

[Original byte and encoded hashes](bzip2-fixtures.json) · [Exact npm artifact identities](bzip2-install-receipt.json) · [Pinned source recipes](bzip2-source-receipts.json) · [Existing codec overlap](bzip2-baseline-overlap.json) · [Frozen drivers/runtime hashes](bzip2-run-receipt.json) · [All trial keys and pending/failed status](bzip2-summary.json) · [Independent numeric verification](bzip2-integrity.json).

The initial report is preserved. This audit remains active through 25 December 2026, 16:36:17 UTC.

## Excluded failed work

| Run | Failure | Exit |
|---|---|---:|
| bzip2-qualification-node-legacy-wasm-random-large | Detached ArrayBuffer during source copy | 7 |
| bzip2-qualification-bun-legacy-wasm-random-large | Detached ArrayBuffer during source copy | 7 |

The original legacy bzip2-wasm API fails the 16 MiB pseudorandom fixture on both hosts during source copying after WASM memory growth. It keeps a typed-array view captured before allocation. These failures have no successful cost; the original package is not patched for the comparison. Small/medium successful cells do not qualify large-input behavior.
