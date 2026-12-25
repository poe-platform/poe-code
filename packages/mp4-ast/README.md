# Media Container AST

Inspect or reshape media at the container level before deciding whether pixels or samples need decoding. Media Container AST exposes tracks, timing, metadata, and byte ranges for operations such as probing, slicing, concatenation, and muxing.

Use it to build media commands that need to select a segment or explain a file's streams. Retained probes can inspect supported sources without loading the complete file, and the host supplies any codec and resource capabilities the operation needs.

```mermaid
flowchart LR
    Need["Media file to inspect or reorganize"] --> Work["Read tracks and timing; select<br/>or combine media"]
    Work --> Result["Useful stream information or a<br/>transformed container"]
```

## Get started

Given MP4 bytes supplied by your application:

```ts
import { parseMp4, probeMp4 } from "@poe-code/mp4-ast";

declare const bytes: Uint8Array;
const document = parseMp4(bytes);
const metadata = probeMp4(bytes);
console.log(document, metadata);
```

Asterisk `.sln` files are recognized as raw 16-bit little-endian PCM at 8 kHz mono, including explicit `sln` format selection for pipe input.

Use retained-source probes when you need metadata without loading the full media payload. MP4 frame reports describe container samples in presentation order; they do not decode or validate compressed payloads. Decoder-only fields such as `pict_type` are absent. Pixel formats and multichannel layouts are reported only when the codec configuration establishes them. Byte-buffer probes replay successive edit segments for all-key video. Raw MOV edits retain partially covered leading packets and align timestamps to the first presented sample. Source probes replay repeated and reordered edit segments without copying media payloads; use `advancedEditList: false` for the original sample order or `ignoreEditList: true` to ignore edit timing. MP4 video probes report timestamp cadence (`r_frame_rate`) separately from the average frame rate (`avg_frame_rate`), preserving variable packet timing. MP4 `mdcv` mastering display and `clli` content light metadata appear in stream side data with their original precision, after any display matrix. MP4 `st3d` stereo packing appears in stream side data as 2D, top and bottom, or side by side, after any display matrix. MP4 `sv3d` metadata adds spherical projection, pose, cubemap padding, and tiled equirectangular pixel bounds after stereo data.

## What you can do

| Task                                          | API                                                 |
| --------------------------------------------- | --------------------------------------------------- |
| Inspect MP4 boxes and tracks                  | `parseMp4Boxes`, `parseMp4`                         |
| Read media metadata                           | `probeMp4`                                          |
| Write an edited document                      | `serializeMp4`                                      |
| Encode H.264 with presets, tunes, Annex A levels, reference limits and 8/10-bit planar YUV; retain luma when resampling 8-bit YUV chroma | `encodeH264PresetTrack` |
| Combine or select media                       | `concatMp4`, `sliceMp4`, `muxMp4`                   |
| Inspect retained media without loading it all | `probeMp4Source`, `scanMp4Packets`, `scanMp4Frames` |
| Encode quality-based MP3 | `mp3Ast().serialize(document, { audioQuality: 2 })` |
| Encode fixed-rate MP3 | `mp3Ast().serialize(document, { audioBitrate: 192000 })` |
| Read other containers                         | Container plugins exported by the package           |
| Write Blu-ray transport streams              | `serializeMpegTs(doc, { mpegtsM2tsMode: true })`       |
| Preserve MPEG-TS timestamps | `serializeMpegTs(document, { mpegtsCopyTs: true })` skips the presentation delay while keeping PCR one mux delay before DTS |
| Repeat MPEG-TS service announcements | `serializeMpegTs(document, { sdtPeriod: 0.5 })`; seconds, independent of `patPeriod`, with zero repeating SDT before every media packet |

The package also provides codec configuration parsers, audio and video helpers,
subtitle readers, and adapters for containers such as Matroska, MPEG-TS, AVI,
ASF, MXF, NUT, AIFF, and Ogg. MPEG-TS preserves AC-3 syncframes and private PES;
`serializeMpegTs(document, { mpegtsSystemB: true })` selects DVB AC-3 signaling.
MPEG-2 video probes retain the encoded packet bytes, transport positions, and
original 90 kHz presentation and decode timestamps, including reordered pictures.
H.264 MPEG-TS packet probes expose PES stream IDs in `side_data_list`, preserving
the parser's placement and omitting side data on the final buffered packet.
Set `mpegtsTransportStreamId` to change the PAT and SDT transport ID together;
the service and original network IDs remain unchanged.
Ogg Vorbis parsing and packet probes expose individual audio packets, their starting
page offsets, overlap timing, and final discard padding. Codec headers remain in
the track configuration for decoding and stream copy. Simultaneous Vorbis streams
are supported; chained Vorbis streams are rejected when requesting packet records.
Metadata-only probes do not decode audio packets.
Set `mpegtsOriginalNetworkId: 513` to select the SDT original network ID (default: 65281).
WAV input supports RIFF, RIFX, RF64, BW64,
and Sony Wave64; RF64 and BW64 use `ds64` sizes for bounded retained and streaming
reads. The raw G.726 plugin reads and writes headerless,
big-endian 32 kb/s mono audio at 8000 Hz. Probing preserves packet bytes, timestamps, and short-final-packet flags; output includes a padded final nibble. MOV and Matroska output also support G.726 at 16–40 kb/s,
retaining encoded packets and exact audio duration. MOV output supports `audioCodec: "pcm_f32le"` with float32 samples and QuickTime `fl32` little-endian signaling. MP3 byte and seekable-source probes expose ID3 cover art as selectable video streams with one packet and frame per picture. Matroska PNG covers expose one packet with the original attachment bytes; text attachments remain metadata-only. Matroska/WebM packet payloads borrow their original input bytes, excluding block and lacing headers. Fixed, Xiph, and EBML laces expose each frame separately. ASF and MXF expose stream metadata and encoded
packets; NUT probing also accepts compressed audio and video codecs. NUT audio
output supports linear PCM and G.711 A-law/mu-law, including lossless packet copy.
Seekable NUT probes report the indexed container duration while parsing and copying
retain every decoded sample, including the full final packet.
AVI stream probes report the encoded scale/rate clock and declared tick duration, including
empty video chunks, while parsed samples retain their internal timestamps. AVI output preserves I420 (`yuv420p`) packet bytes and retains or constructs the matching bitmap header. Unsupported AVI streams retain their original slots as `unknown` tracks and preserve their packet bytes, so later audio and video stream indices stay unchanged.
RealText probes retain time tags, markup, and whitespace in packet sizes and
payloads. VPlayer probes likewise retain encoded line separators (`|`) and original
packet bytes, including empty timed packets and their 1/100-second clock.
Parsing still returns decoded captions by default and omits empty closing cues; use
`{ decodeSubtitles: false }` to read the original packet bytes.
PNG, JPEG, TIFF, BMP, Netpbm and QOI probes read headers without decoding pixels or consuming decoded-frame quotas.
PNG frame probes expose plain and compressed text tags and embedded ICC profile names and uncompressed sizes without decoding pixels;
compressed metadata uses the caller’s CPU and memory limits, and profile bytes are discarded as they are counted.
JPEG frame probes expose EXIF display matrices, including reflections, while preserving coded dimensions and pixels.
Container support and codec decoding are separate capabilities;
recognizing a container does not promise decoding of every stream inside it.

## Host-supplied media and resources

Callers provide bytes or retained read capabilities and own their lifetime,
resource limits, and cancellation. HLS and DASH readers use an explicit
`resolveResource(uri)` callback for local playlist resources; the parser does not
fetch them implicitly.

WAV serialization admits PCM storage, metadata, and output buffers under
`maxMemoryBytes` before allocating them. Temporary storage is released on success
or failure. A shared `budget` retains the returned bytes; call
`budget.releaseMemory(output.byteLength)` when you discard the output.
AAC decoding supports HE-AAC's expanded output sample rate while retaining
container timing and presentation edits, and accepts the same budget as the
fourth argument to `decodeAacTrack`.
Decoder scratch and PCM copies are admitted before allocation; returned channel
arrays remain charged until you release their combined `byteLength`.

HLS supports MPEG-TS and fragmented MP4 media with initialization and byte-range
segments. Encrypted HLS and multi-variant or nested master playlists are
unsupported. DASH supports a static single Period and selects the first
representation per adaptation set; DASH byte-range segments are unsupported.
Missing resources produce errors.
MPEG-TS and local HLS probes retain original H.264 Annex B packet sizes and bytes
for data dumps and hashes, while samples remain AVCC for decoding and remuxing.

This is a private workspace engine used by Safe Bash media commands.
