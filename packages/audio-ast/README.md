# Audio AST

Get the audio information a workflow needs without launching a media utility for every file. Audio AST exposes container metadata, tags, timing, and PCM operations as JavaScript data, with retained probes for cases that only need stream details.

Use it to catalog recordings, update tags, or prepare samples for another stage. ID3v2 tags preserve whitespace up to their text terminator; ID3v1 fixed-width padding is trimmed. Metadata-only probes can skip audio payloads where supported; full parsing and processing retain the format-specific limits below.

```mermaid
flowchart LR
    Need["Recording to catalog or edit"] --> Work["Read tags and timing or process samples"]
    Work --> Result["Useful metadata or updated audio bytes"]
```

## What you can do

| API                                                                              | Use                                                                                                                          |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `parseAudio(bytes)`                                                              | WAV, AIFF/AIFC, AU, VOC, DVMS, SampleVision, MP3, FLAC, Ogg Vorbis/Opus, and M4A audio AST with byte spans, metadata, pictures, and stream timing                    |
| `probeWavSource({ size, read }, { signal })`                                     | Strict WAV stream metadata and INFO/embedded ID3 text tags through caller-owned retained reads; skips samples and AST nodes  |
| `probeFlacSource({ size, read }, { signal, onComment })`                         | Strict FLAC metadata validation with bounded ranges; skips frames, pictures and seek-point models                            |
| `probeId3Source({ size, read }, { signal, onTag })`                              | ID3v2 validation with bounded reads and replayable text spans; skips picture models                                          |
| `probeMp3Source({ size, read }, { signal, onTag })`                              | Strict MPEG timing and ID3 tags through bounded source reads; skips encoded samples                                          |
| `readOgg(bytes)`                                                                 | Validated Ogg packets with logical stream IDs and page granules                                                              |
| `oggCrc(bytes, crc = 0, pageOffset = 0)`                                         | Incremental Rust CRC with the Ogg checksum field treated as zero; preserves borrowed bytes                                   |
| `scanOggPages(source, { signal, checkpoint })`                                   | Verified Ogg page spans from retained ranges or sequential bytes; bounded CRC validation without payload models              |
| `probeOggStreamSource({ head, comments, granule, size }, { signal, onComment })` | Opus/Vorbis logical-stream metadata from indexed packet sources; replayable comment spans                                    |
| `probeAudio(bytes)`                                                              | Format, stream, duration, bitrate, and normalized tags                                                                       |
| `writeAudioMetadata(bytesOrAst, tags, { pictures })`                             | Merge tags and preserve encoded audio; regenerate container sizes, MP4 chunk offsets, and Ogg checksums                      |
| `parseId3(bytes)`                                                                | Read standalone ID3v2.2/2.3/2.4 tags, frames, pictures, and CHAP chapter times/tags, including tags embedded in AIFF and WAV |
| `encodeId3(tags)`                                                                | Encode an ID3v2.4 header with standard and user-defined text tags                                                            |
| `decodePcm(bytesOrAst)`                                                          | Decode integer and IEEE float WAV to planar `Float64Array` channels                                                          |
| `encodeWav(pcm, options)`                                                        | Encode 8/16/24/32-bit integer or 32/64-bit float WAV, with optional INFO tags                                                |
| `transformAudio(pcm, effects)`                                                   | Apply ordered trim, pad, rate, channels, extract, normalize, and fade effects                                                |
| `concat(buffers)` / `stats(pcm)`                                                 | Join compatible PCM buffers; measure peak/RMS dBFS, DC offset, crest factor, and zero crossings                              |

## Get started

```ts
import { parseAudio, decodePcm, transformAudio, encodeWav } from "@poe-code/audio-ast";

const info = parseAudio(inputBytes);
console.log(info.format, info.duration, info.tags.title);

const pcm = transformAudio(decodePcm(inputBytes), [
  { type: "trim", startSec: 1, durationSec: 5 },
  { type: "channels", channels: 1 },
  { type: "rate", sampleRate: 16000, method: "sinc" },
  { type: "normalize", targetDb: -3 },
  { type: "fade", inSec: 0.1, outSec: 0.2 }
]);
const outputBytes = encodeWav(pcm, { bitsPerSample: 24 });
```

## Usage notes

Inspect audio containers, edit their metadata, and process PCM samples in JavaScript without subprocesses. This private engine and its Rust/WebAssembly checksums are bundled into the safe-bash audio tools.

DVMS inspection requires `{ filename: "recording.dvms" }` because its header has no magic signature. It validates the 120-byte header and exposes mono 8 kHz CVSD metadata without decoding samples. Stream samples describe decoded frames; SoX inspection separately reports its historical whole-file bit count.

AIFF/AIFC and AU inspection supports integer and IEEE float PCM, A-law and mu-law. VOC inspection validates blocks through the first sound block and identifies legacy, extended and version 1.20 sound headers, including Creative ADPCM and SoX-produced PCM16 files; it reports unknown duration without scanning later blocks or expanding repeat loops. SampleVision 2.1 inspection reports mono signed 16-bit PCM timing and annotations from its header and trailer. These formats validate the inspected container bounds without decoding samples; their metadata writing is unsupported.

WAV inspection supports integer/float PCM, A-law, mu-law, Microsoft ADPCM and IMA ADPCM. ADPCM timing uses block layouts, including partial final blocks, without decoding samples. WAV parsing includes extensible format precision/channel masks, INFO, Broadcast Wave (`bext`), and `fact`. Pass `{ seekable: false }` to `parseAudio`, `probeAudio`, or `probeWavSource` for pipe input: leading tags are preserved and metadata after the first audio data chunk is ignored. MP3 inspection walks MPEG-1/2/2.5 Layer III frames, reads Xing/Info/VBRI, and accounts for recognized LAME/Lavc encoder delay and padding. ID3v1 and ID3v2.2/2.3/2.4 expose text, comments, and artwork; ID3 TEN/TENC expose `encoded_by`, distinct from the TSSE `encoder` tag; ID3v2 PRIV frames expose `id3v2_priv.<owner>` tags with native ffprobe binary escaping; writing uses UTF-8 ID3v2.4. FLAC exposes STREAMINFO, MD5, seek tables, comments, and pictures. Leading ID3v2 tags retain physical byte offsets; their text tags are used only when FLAC comments provide no metadata. Ogg supports continuation pages, logical streams, Vorbis/Opus comments and picture comments, and Opus pre-skip. Ogg streams also expose `tags` with original comment field names, while top-level tags remain normalized. M4A supports AAC, ALAC, and Opus sample descriptions, movie/media timing and presentation edit lists, iTunes text/track/disc tags and artwork, and 32/64-bit chunk offsets.

Compressed formats support inspection and metadata editing; decoding and encoding compressed audio are outside the PCM API. Metadata writing preserves unknown container chunks and blocks. ID3 frames with unsupported transformation flags or unmappable v2.2 identifiers cause a rewrite error rather than silently losing data. Fragmented MP4 editing is rejected because fragment-relative offsets require a different writer. Truncated structures, inconsistent layouts, invalid checksums, and unsupported encodings throw errors. AST byte arrays are views of the input; keep the input immutable while using its AST. Silence has `-Infinity` peak/RMS dBFS and zero crest factor. Zero crossings are counted per channel, ignoring intervening zero-valued samples.

`probeFlacSource` validates the same STREAMINFO, comment, picture and seek-table structures as the resident parser. Supply `onComment({ block, offset, length })` to receive raw UTF-8 comment spans without reading or retaining vendor, comment, picture or encoded-audio payloads. `normalizeVorbisCommentKey(name)` shares the resident parser’s uppercase and alias mapping with span consumers. Duplicate comments join within one block; later blocks replace matching tags, so retain the block identity when indexing spans. Callbacks may precede a later validation failure; publish their output only after probing succeeds. Without the callback, the explicit convenience mode collects normalized tags with incremental UTF-8 decoding and at most 16 KiB reads. The caller owns the source and its lifetime. `flacFormatTags(ast.nodes)` exposes FFmpeg-compatible container names and joins case-insensitive duplicate comments with semicolons in source order, retaining the last key spelling without changing the editor’s normalized `ast.tags`.

`probeId3Source` preserves ID3v2.2/2.3/2.4 text names, user-text descriptions, comments, transformation flags, extended headers, footer validation and unsynchronization. Supply `onTag(span)` to avoid collecting tag strings; later spans replace earlier values with the same key. `readId3Text(source, span, { signal, checkpoint })` replays decoded fragments, including UTF-16 BOM handling, with reads and byte buffers at most 16 KiB. Apply NUL termination and trailing whitespace removal to obtain the resident parser’s text semantics. Spans with `binary: true` represent PRIV payloads: replay returns escaped bytes and must be preserved without trimming. A supplied `checkpoint` lets callers yield during scans. The source remains caller-owned and must stay alive through span replay. Callbacks can precede validation failures; publish only after probing succeeds. Without `onTag`, the explicit convenience mode collects text values. This API inspects the ID3 tag, not the following MPEG audio stream.

`probeMp3Source` shares MPEG-1/2/2.5 frame validation and Xing/Info/VBRI timing with the resident parser, including encoder delay and padding. It retains one bounded first-frame descriptor for declared VBR byte-rate formatting. MP3 readers use ID3v1 metadata only when ID3v2 has no metadata. Supply `onTag` to receive replayable ID3v2 text spans or bounded ID3v1 `{ key, value }` fallback fields. Without the callback, the explicit convenience mode collects tag strings. Reads are at most 16 KiB for ID3 and 192 bytes for MPEG metadata. The caller owns source lifetime, cancellation and optional cooperative checkpoints. Callbacks can precede later frame errors; publish only after the complete probe succeeds.
