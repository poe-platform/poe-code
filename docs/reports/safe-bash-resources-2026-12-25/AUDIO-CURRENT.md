# WASM audio decoders: cost and exact output — interim

These use independent native libsndfile encoding and reference decoding. Every measured output checks channel count, sample rate, exact frame count and every PCM sample against that reference. All120cold trials pass, with ten per codec/duration cell.

| Codec / input duration | Valid cold trials | Peak RSS range MiB | Median CPU seconds |
|---|---:|---:|---:|
| flac-large | 10 | 140.5–148.4 | 0.2292 |
| flac-medium | 10 | 81.6–86.3 | 0.1159 |
| flac-small | 10 | 74.8–76.1 | 0.0900 |
| mp3-large | 10 | 112.4–135.8 | 0.2455 |
| mp3-medium | 10 | 76.3–80.3 | 0.1074 |
| mp3-small | 10 | 64.6–65.8 | 0.0637 |
| opus-large | 10 | 141.2–166.4 | 0.3379 |
| opus-medium | 10 | 81.6–88.5 | 0.1386 |
| opus-small | 10 | 72.8–74.2 | 0.0947 |
| vorbis-large | 10 | 172.7–186.6 | 0.3645 |
| vorbis-medium | 10 | 84.8–113.7 | 0.1390 |
| vorbis-small | 10 | 67.8–69.1 | 0.0790 |

Small, medium and large mean1,10and60seconds of48kHz stereo audio. The source combines a chirp, separate right-channel tone, deterministic noise and impulses. It repeats a one-second waveform; this is not a diverse music/speech corpus. Whole-process costs include decoder initialization, input/reference loading and complete waveform validation; decoded phase timings are separately recorded. Encoded sizes and codec default quality differ, so these are deployment costs, not equal-quality codec rankings.

The original short mono Opus fixture still fails:36168decodedframes instead of36000. A controlled re-page diagnostic leaves all38Opuspackets, pre-skip312 and finalgranule36312 unchanged. Only splitting the single audio Ogg page into two pages with correct CRC/midpointgranule changes the wrapper result to36000. Native libsndfile decodes byte-identical PCM before and after. Pinned codec-parser2.5.0/OggOpusDecoder1.7.5 therefore has an observed page-boundary trimming limitation even though all three longer fixtures pass. No third-party source or engine bytes were patched.

Sources: audio-scaled-fixtures.json, audio-scaled-receipt.json, audio-scaled-current-summary.json and opus-page-boundary-qualification.json. Four20call medium-input processes remain separate from the cold counts.

Supporting evidence: [audio-scaled-fixtures.json](audio-scaled-fixtures.json) · [audio-scaled-receipt.json](audio-scaled-receipt.json) · [opus-page-boundary-qualification.json](opus-page-boundary-qualification.json).
