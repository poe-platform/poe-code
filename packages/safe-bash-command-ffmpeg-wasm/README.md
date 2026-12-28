# FFmpeg Wasm commands

Encode, filter, and inspect media with upstream FFmpeg 8.0.1 in Safe Bash on Node
and Bun. Inputs and outputs use the shell's virtual filesystem and binary pipes.

Local static DASH manifests are supported by the FFmpeg 8.0.1 WASM runtime with
libxml2 2.15.4. Place the MPD and its initialization/media segments in the virtual
filesystem, then use `ffprobe -f dash -show_streams -show_packets -of json manifest.mpd`
or `ffmpeg -f dash -i manifest.mpd output.mp4`. Relative segment paths resolve
beside the MPD. HTTP/network resources remain unavailable; the usual filesystem,
output and memory limits apply. The earlier WASM package 0.0.100 omitted this
demuxer; native FFmpeg 6.1.1 captures are references, not a runtime fallback.

| Commands | Uses |
| --- | --- |
| `ffmpeg` | Audio/video conversion, filtering, H.264, AV1 decoding, MP3, Vorbis, Opus, PNG, WebP, text and subtitles |
| `ffprobe` | Stream metadata, containers, JSON reports |

AV1 video uses the bundled dav1d software decoder without a GPU. For example,
`ffmpeg -i video-av1.mkv -pix_fmt rgb24 -f rawvideo -` streams decoded RGB frames
through the binary pipe, under the command's memory, work and cancellation limits.

Set `FFMPEG_DATADIR` to a virtual preset directory and use `-apre tinyA` to
load `tinyA.ffpreset`. For example, `acodec=pcm_s16le` and `ar=16000` on separate
lines select PCM16 output at 16 kHz. Preset `ar` preserves the sample frames,
matching FFmpeg 7; use CLI `-ar 16000` when you want resampling.

Use `-af "aresample=48000:resampler=soxr:precision=28:cheby=1"` for high-quality
SoX resampling. `precision` accepts 15–33 bits (default 20); `cheby=1` selects
Chebyshev passband shaping. `resampler=swr` retains FFmpeg's default resampler.

Use `-vf "ciescope=gamma=1.2"` with packed `xyz12le` raw video to project XYZ
samples using FFmpeg 7 gamma behavior. Non-finite chromaticities are skipped;
RGB inputs retain their existing projection regardless of input gamma.

Use `-vf derain=model=/model.pb:input=x:output=y` to apply a portable TensorFlow
GraphDef from the virtual filesystem to RGB24 video. Float32 NHWC models with
`Placeholder`, `Square`, and `Identity` nodes are supported, including named
tensor chains. Models are limited to 64 KiB and 128 nodes; other operations,
types, and incompatible shapes fail explicitly. Elementwise graphs compile to
a 256-byte lookup without frame-sized intermediate tensors. Frame storage,
model reads, output, and cancellation use the command's existing limits.

```ts
import { ffmpegCommands, preloadFfmpegWasm } from "safe-bash-command-ffmpeg-wasm";

await preloadFfmpegWasm();
shell.use(ffmpegCommands({ limits: { memoryBytes: 256 * 1024 * 1024 } }));
```

Use `-filter_complex '[0:v][1:v]libvmaf=n_threads=1:log_fmt=json:log_path=/scores.json[v]'`
with `-map '[v]'` to compare distorted video against a reference using libvmaf 3.0.0.
The first input passes through unchanged; per-frame scores are written to the
virtual filesystem. Add `:n_subsample=2` to score every second frame.

Use `-filter_complex '[0:v][1:v]signature=nb_inputs=2:detectmode=full'` to find
matching video sequences while preserving the first video's frames. Matching
messages appear at `-v info`; `detectmode=off` disables them. The `th_d` and
`th_dc` word thresholds preserve FFmpeg 7's integer scoring and candidate order.

Use `ssim360=use_tape=1:main_projection=c2x3:ref_projection=c2x3:main_stereo=mono:ref_stereo=mono:stats_file=/stats`
to compare rotated cube maps. Set `main_pad` and `ref_pad` independently to the
padding fraction on each input's faces. The reference determines the sampling
resolution, and the main video passes through unchanged.

Use `-init_hw_device vulkan=sw:0,linear_images=1 -filter_hw_device sw`
with `-vf "hwupload,hwdownload,format=rgba"` for a software RGBA round trip.
It preserves every byte including alpha without host GPU access or extra frame
storage. Use any unique device name and `linear_images=0` or `linear_images=1`.
With multiple registrations, filters default to the last device and emit a warning;
`-filter_hw_device NAME` selects a registered device explicitly and suppresses it.
Software filters such as `hflip` and `vflip`
can run before upload and after download. This profile supports adjacent
upload/download pairs in `-vf` or `-filter:v`, followed by `format=rgba`.
For a single rawvideo input, `-hwaccel vulkan` before `-i` also supplies the
software upload device, without explicit registration. The default selector and
`-hwaccel_device 0` use the same device; `-hwaccel none` supplies no device.
Physical devices and direct mapping are unsupported.

Use `-vf "dnn_processing=model=/m.pb:input=x:output=y"` for named RGB24 model
processing with the same portable GraphDef backend and limits as `derain`.

Use `-vf "dnn_detect=model=/detect.xml:input=x:output=y:backend_configs=layout=nchw,dnn_classify=model=/classify.xml:input=x:output=y:backend_configs=layout=nchw,showinfo"`
to detect objects and classify each detected region while preserving RGB24 pixels.
Without detection boxes, classification passes frames through without labels.
`confidence=0.8` suppresses lower classification scores while retaining detections;
`labels=/labels.txt` names classes and `target=1` selects a detection label.
This uses the same bounded model profile as detection, described below. Worker
memory, work and cancellation limits apply; no OpenVINO installation is needed.

Use `-vf "dnn_detect=model=/detect.xml:input=x:output=y:backend_configs=layout=nchw,showinfo"`
to attach SSD detection boxes while preserving RGB24 frame bytes. The matching
OpenVINO IR v11 `.xml` and `.bin` files are read from the virtual filesystem.
Set `confidence=0.9` to raise the default 0.5 threshold. This portable profile
supports float32 NCHW `Parameter`, `Const`, `ReduceMean` over axes 1/2/3 with
`keep_dims=true`, scalar or same-shape `Add`/`Multiply`, and `Result`, with
`[1,1,N,7]` SSD output. It limits files to 1 MiB, graphs to 128 nodes, each tensor
to 1,048,576 values, total tensors to 4,194,304 values, frames to 4,194,304 pixels,
and detections to 4,096 per frame. Other model operations are rejected.

Use `-vf "convolution=0m=1 2 1:0rdiv=0.25:0bias=3:0mode=column"`
to filter Y vertically while preserving Cb, Cr and alpha. Set `1m` through `3m`
and their matching divisor, bias and mode options to filter those planes independently.
Column kernels retain sample precision on narrow frames and across filter threads.

Use `-vf mcdeint=mode=fast:parity=tff:qp=2` for top-field-first deinterlacing,
or `parity=bff` for bottom-field-first. YUV444P input retains FFmpeg 7's YUV420P
filtering and chroma conversion, with distinct results for the two field parities.

Use `-vf showpalette=s=2 -pix_fmt gray` with gray raw video to render a 32×32
palette for every input frame. RGB-to-gray8 conversion preserves FFmpeg 7 rounding.

Use `geq=g=p(X\\,Y):b=p(X\\,Y):r=p(X\\,Y):a=p(X\\,Y):i=nearest`
to evaluate each GBRAP plane independently. Bilinear sampling retains FFmpeg 7
edge clamping to the penultimate row and column; nearest sampling includes the
last row and column. Alpha is evaluated separately from the color planes.

Use `-vf frei0r=invert0r` (or `frei0r=filter_name=invert0r`) to invert RGB
while preserving alpha. Applying it twice restores the original RGBA pixels.
Use `-vf frei0r=filter_name=brightness:filter_params=0.75` to brighten RGB while
preserving alpha. Brightness ranges from `0` (black) through `0.5` (unchanged,
the default) to `1` (white). Both effects are built in; other frei0r plugins are
unsupported.

Use `-vf vidstabdetect=result=/moves.trf` to analyze camera motion while retaining
the original video pixels. Then use `-vf vidstabtransform=input=/moves.trf`
to stabilize the video. The motion file stays in the virtual filesystem. Native
binary motion files can be applied to grayscale rawvideo while retaining its
dimensions and frame count.

Set `accuracy=7` to select fewer motion fields, `stepsize=2` to use a finer search,
and `shakiness=7` to configure detection. Add `fileformat=ascii` for readable motion
records. Search-field geometry matches the native detector on every host.

Use `[0:a]adrawgraph=size=128x96:m1=lavfi.signalstats.YAVG[v]` with
`-map '[v]' -pix_fmt rgb24` to render audio metadata as video. Missing metadata
keys leave the graph background unchanged, including when draining at EOF.

Use `anequalizer=params='c0 f=1000 w=200 g=6 t=0':curves=1:size=64x32[a][v]`
to equalize audio and render its frequency response together. Map `[a]` for audio
and `[v]` for RGBA video; `mgain`, `fscale=lin|log`, and `colors=blue|yellow`
control the display. Each input audio frame produces one response frame.

Use `aiir=response=1:size=64x32:rate=20` to visualize the configured IIR
frequency response. Response frames follow `rate` through the end of the audio;
`-frames:v` limits video output independently of audio block sizes.

Use `[0:a]agraphmonitor=size=128x96[v]` with `-map '[v]' -pix_fmt rgb24`
to monitor an audio filter graph as video. Muxed output sink labels retain their
FFmpeg 7 names so recorded graph frames remain stable.

Use `-af rubberband=tempo=1.5:pitch=2` to change tempo and pitch independently
with Rubber Band 3.3. Tempo and pitch factors range from 0.01 to 100; the filter
also supports upstream transient, detector, phase, window, smoothing, formant,
pitch-quality and channel modes.

Use `-c:v libx264 -profile:v baseline` (or `-c:v h264`) for Constrained
Baseline video without B frames, or `-profile:v high` for High profile. Profiles
apply to the next output; invalid encoder settings preserve existing output files.

Use `-c:v libwebp_anim -lossless 1` for animated WebP with exact color and alpha,
or `-c:v libwebp -lossless 1` for a still image. WebP encoding is lossy by default;
`-loop 2` sets the animation loop count.

Packed `bgra64le`, `bgra64be`, `rgba64le`, and `rgba64be` raw video retain every
16-bit color and alpha sample when copying, passing through `null`, or changing
channel order and endianness at the same dimensions.

Use `[0:v][1:v][2:v]mix=inputs=3:weights='1 2 1'[out]` with `-map '[out]'`
to blend matching video streams. Weights repeat their final value for omitted
inputs; nonzero `scale` overrides normalization and `planes` selects planes to mix.
Gray8, Gray16 and 10-bit YUV retain native sample precision and nearest-even rounding.

Use `pp=hb`, `spp=quality=2:qp=3`, `fspp=quality=4:qp=3`, or
`uspp=quality=1:qp=3` to reduce block artifacts
in 8-bit grayscale video while preserving frame count and timing. FSPP also
processes planar YUV, with quality 4 or 5 selecting the sampling density and
fixed-point rounding matching FFmpeg 8.1. USPP also
processes planar YUV, with `codec=snow` (default) or `codec=mpeg4` selecting its
compression method, for example `uspp=quality=2:qp=16:codec=mpeg4`. The `pp` filter
retains the upstream FFmpeg 7.0.2 postprocessor removed in FFmpeg 8.
For YUV420P video, `pp=de` applies default deblocking and deringing, while
`pp=al` adjusts luma levels and preserves chroma and frame count.

Use `zscale=w=16:h=16:filter=point` to resize grayscale video with nearest-neighbor
sampling while preserving frame count and timing.

Use `sr=model=/model.pb:input=x:output=y` with grayscale video for a TensorFlow
GraphDef containing a float `Placeholder`, int32 size `Const` tensors, and
`ResizeNearestNeighbor` operations. The model determines output dimensions,
without a second scaling pass. Models stay in the virtual filesystem and are
limited to 1 MiB and 128 nodes; intermediate frames share the worker memory
ceiling. Other graph operations and non-default resize coordinate modes are
explicitly unsupported. No TensorFlow installation or accelerator is required.

The `hue` filter processes 10-bit and 16-bit planar YUV at native depth.
Use `hue=s=0` to neutralize chroma while preserving every luma bit.

Use `[0:v][1:v]fieldmatch=ppsrc=1[out]` to choose field matches from a
preprocessed video while retaining pixels from the clean second input.

Use `[0:v][1:v]framepack=format=lines[out]` (or `format=columns`) to
interleave stereo views with native YUV plane layout and unchanged frame timing.
Numeric formats `6` and `7` select the same modes. Packing stops when the shorter
input has no remaining frame.

Use `-frame_drop_threshold 0.1 -r 5 -fps_mode cfr` to control frame dropping
after timestamp edits. `setpts` clears frame-rate metadata by default, preserving
FFmpeg 7 timestamp precision and end-of-stream duplication. Set `strip_fps=0`
explicitly to retain the input frame-rate metadata.

Network protocols and host device inputs are disabled. Lavfi sources are
available, including `mptestsrc=rate=4` at its fixed 512×512 dimensions.
Use `frei0r_src=size=32x32:framerate=4:filter_name=onecol0r:filter_params=red`
for an opaque solid-color source, with `-frames:v 3` to emit three frames.
The bundled `onecol0r` source supports FFmpeg color names and RGB fractions
such as `1/0/0`. Use `filter_name=test_pat_B` for eight opaque color bars
(white, yellow, cyan, green, magenta, red, blue, black) at the requested frame
rate. Its default pattern is supported; other test cards and frei0r source
plugins are unavailable.
Unscaled YUV420-to-RGB24/BGR24 conversion preserves native fixed-point rounding.
Text and subtitle filters include a fallback font; custom fonts can be
read from the virtual filesystem. Use `subtitles=filename=/captions.srt:wrap_unicode=1`
to wrap long captions at Unicode line breaks, including hyphens. ASS captions retain their authored colors and
opacity on RGB and RGBA frames. Native worker threads are terminated on cancellation; file, stream,
operation, timeout, and linear-memory limits are enforced. The default Wasm
memory ceiling is 512 MiB for FFmpeg and 256 MiB for FFprobe; host worker overhead needs additional process memory.

For a bundled host, copy `dist/runtime/` beside the bundle and pass its directory
URL to `preloadFfmpegWasm` before sealing host filesystem access. Assets are loaded
once per process; each engine compiles only on its first command. This package requires Node or Bun worker threads.
FFprobe shares FFmpeg's binary data through `ffprobe.wasm.patch.gz`; preloading
restores the exact FFprobe module. Custom byte loaders must read both the Wasm
file (`ffmpeg.wasm.br`) and its compressed patch from the supplied asset URL.
Preloading restores both original modules before compiling them.

The JavaScript integration is MIT licensed. The bundled FFmpeg/x264 runtime is
GPLv2-or-later; runtime license texts are included in `dist/runtime/`.

Browser hosts must serve the runtime assets, enable cross-origin isolation
(`Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`),
and permit `blob:` workers in their content security policy.
