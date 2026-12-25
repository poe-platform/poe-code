# FFmpeg video encoding — interim comparison

15/15 routes qualified; 0 failed qualifications. 150/150 successful cold trials; 15 cells have ten valid trials.

The original FFmpeg command matrix measures audio resampling. This is additional video work: twelve deterministic moving YUV420p frames at 8 fps, encoded to H.264/MP4 with libx264, ultrafast preset, CRF 18 and one requested encoding thread. The three resolutions are 320×180, 640×360 and 1280×720. Every encoded output is decoded by the separately pinned native FFmpeg after the measured process exits; all frames, geometry, presentation timestamps and all three pixel planes are checked.

Each successful cold cell shows whole-process peak RSS range MiB / median process CPU seconds, with valid/attempted counts. Qualification/import/help readings are never substituted for these ten-trial costs. Pending and failed workloads carry no successful resource value.

| Resolution | Published adapter · Node | Published adapter · Bun | Upstream WASM · Node | Upstream WASM · Bun | Native FFmpeg CLI |
|---|---:|---:|---:|---:|---:|
| 180p | 331.7–351.2 / 1.4349 (10/10; target 10) | 222.6–243.2 / 0.8743 (10/10; target 10) | 432.0–451.3 / 0.9237 (10/10; target 10) | 317.4–335.4 / 0.7842 (10/10; target 10) | 15.9–16.3 / 0.0071 (10/10; target 10) |
| 360p | 443.5–476.7 / 1.7110 (10/10; target 10) | 245.1–272.1 / 1.0155 (10/10; target 10) | 456.4–473.7 / 1.0249 (10/10; target 10) | 352.6–362.6 / 0.8999 (10/10; target 10) | 20.9–21.1 / 0.0139 (10/10; target 10) |
| 720p | 565.2–699.2 / 2.4737 (10/10; target 10) | 371.4–421.3 / 1.7203 (10/10; target 10) | 547.2–580.7 / 1.2318 (10/10; target 10) | 430.7–483.2 / 1.1907 (10/10; target 10) | 44.2–44.8 / 0.0393 (10/10; target 10) |

The first qualification used `-s:v`, which the published adapter rejected. Its seven original qualification records remain preserved and were not used for cold costs. This cohort uses the common explicit rawvideo input flags `-pixel_format`, `-video_size` and `-framerate` on every route; decoded geometry, timing and pixels still must pass the same oracle. [Argument equivalence and original failure](video-common-arguments.json).

Upstream WASM uses the exact frozen FFmpeg 8.0.1 package. The independent native decoder/CLI is FFmpeg 7.0.2-static from the SHA-256-verified imageio-ffmpeg 0.6.0 wheel. Its build/version and native OS files differ from the WASM worker, SafeFS copies and resource budgets. The published adapter can itself use native/WASM kernels; this is not labeled a pure TypeScript codec. These differences remain explicit rather than being attributed entirely to the WASM format.

The oracle allows at most 8 levels of mean absolute error per frame/plane on the 8-bit input. Every successful result records its actual error, decoded frame hashes and timestamps. In-memory negative controls reject blank, reversed, truncated, extra-frame, wrong-dimension and wrong-timing output. This synthetic workload establishes the measured encoding task, not general codec compatibility or rate/distortion quality.

Sources: [costs and qualification results](video-summary.json), [exact commands, engines and source hashes](video-common-cold-receipt.json), [native artifact and fixture preparation](video-preparation-receipt.json).
