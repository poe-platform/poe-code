# Portable Media Codecs

Turn encoded recordings into frames and samples that application code can inspect or transform. Portable Media Codecs initializes its runtime on demand and provides supported decoding and audio encoding without a media subprocess or network service.

Use it beneath a preview, analysis, or conversion pipeline that already owns the input bytes. Your pipeline can consume the decoded media directly; the supported formats and allocation limits below determine which workloads fit.

```mermaid
flowchart LR
    Need["Recording your application needs to process"] --> Work["Decode supported video or audio"]
    Work --> Result["Frames and samples for preview<br/>or transformation"]
```

## What you can do

- H.264: CAVLC/CABAC, intra/inter prediction, reference pictures, B-frame ordering,
  SPS cropping, color conversion, and delayed-frame flushing. `scaleVideoPicture(frame, width, height)`
  scales retained native pixels before RGB conversion; it returns `undefined` for
  frames whose RGBA buffer or dimensions have been replaced. Treat decoded buffers as immutable.
- VP8/VP9: `decodeVideo("VP8", packets, new Uint8Array(), maxPixels, budget)` (or `"VP9"`) decodes
  keyframes and interframes with native YUV pixels, timestamps, bounded scratch
  memory, and early iterator disposal.
- AV1: `decodeVideo("AV1", packets, av1C, maxPixels, budget)` decodes pixels in
  software, including reference pictures. Pass an empty configuration when the
  packets include a sequence header. Pixel limits are enforced before frame
  allocation; scratch memory is released on completion, failure or early return.
- HEVC: `decodeVideo("HEVC", packets, hvcC, maxPixels, budget)` decodes reference
  pictures and reordered B frames, preserving native pixels and presentation
  timestamps. Pass the MP4 HEVC configuration record and a pixel limit rounded
  to complete 64×64 coding tree blocks. Scratch memory is released on completion,
  failure, or early iterator disposal.
- H.264 encoding: `encodeH264Preset` accepts all x264 presets from `ultrafast` to `placebo`, preserving packet timestamps and flushing delayed B frames. Its optional `bitrate` argument selects average bitrate in bits per second; zero keeps constant quality. Its optional `qp` argument selects constant quantization (`0` is lossless; `1`–`51` are lossy; `-1` uses the default). Its `crf` argument accepts 0–51 (default 23), including fractional values; CRF 0 preserves input planar YUV samples. The `zeroLatency` argument also accepts x264 tune names (including comma-separated combinations), and `pixelFormat` selects planar 4:2:0, 4:2:2 or 4:4:4 at 8 or 10 bits (`yuv420p` by default). The optional `refs` argument controls reference pictures (`-1` keeps the preset; x264 bounds explicit counts to 1–16). The optional `level` argument selects an H.264 Annex A level such as `3.0`, `4.1`, or `1b`; omitted levels remain automatic. Encoding requires even dimensions up to 4096 and uses a separate static runtime capped at 128 MiB.
- AAC/MP3/Vorbis/Opus/AMR-NB/AMR-WB: `decodeAudio(codec, packets, extra)` decodes access units to planar float PCM, retaining timestamps and priming
  for the container to apply presentation edits. MP3 transforms follow native x86 SIMD rounding for PCM output. Vorbis timestamps are derived in sample units from packet block sizes; the container applies page granules.
- AAC/MP3/AMR-NB/WB encoding: `encodeAudio(codec, sampleRate, channelData, bitrate?, quality?)` produces compressed packets, codec configuration, frame size, and encoder delay from planar PCM for container writers. MP3 quality selects libmp3lame variable bitrate (0 is highest quality, 9 is lowest; fractional values are supported). AMR-WB accepts mono 16 kHz PCM and the nine standard bitrates from 6.6 to 23.85 kb/s. AMR-NB requires mono 8000 Hz PCM; its bitrate defaults to 12200 bits/s and selects the nearest supported mode.
- Ogg audio: Vorbis and mono/stereo Opus packets, codec headers, encoder delay,
  and exact final granule positions. Pass packets to your container writer.

## Get started

```ts
import { decodeH264, encodeOggAudio } from "@poe-code/media-codecs";

// Access units include SPS/PPS, or pass an AVC configuration record as extradata.
for (const frame of decodeH264(packets, extradata, 1920 * 1088)) {
  consumeRgba(frame.width, frame.height, frame.data, frame.pts);
}
const encoded = encodeOggAudio("vorbis", 44100, [leftPcm, rightPcm]);
```

## Usage notes

Decode real H.264 video and AAC/MP3/Vorbis/Opus/AMR-NB/AMR-WB audio, and encode AAC, MP3, AMR-NB/WB, Vorbis or Opus audio in memory, including in
browser and Worker runtimes without Node, network access, or runtime WebAssembly
compilation. The static JavaScript runtime initializes only when a codec is used.
On Bun, the generated audio/decoder and x264 modules also load independently on
first use, including in bundled and compiled applications. Codec calls remain synchronous.

Pass an optional fourth budget argument to `decodeH264` to check CPU, frame and
pixel limits and reserve memory before copying RGBA and native pixel planes.
Yielded buffers remain charged until the caller releases them; decoder disposal
does not release retained pictures. This accounts for JavaScript pixel copies,
not the codec runtime’s entire heap.

Native code and licenses are preserved in [vendor/NOTICE.md](vendor/NOTICE.md).
