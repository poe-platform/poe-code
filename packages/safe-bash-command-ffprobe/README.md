# ffprobe

Learn what is inside a media file before choosing how to process it. `ffprobe` reports streams, durations, container details, and other supported metadata, letting a script select tracks or check input properties without treating the extension as the whole description.

Request JSON for a media catalog, or narrow the report to the fields needed for a conversion decision.

```mermaid
flowchart LR
    Input["An incoming media file"] --> Action["Inspect streams and selected metadata fields"]
    Action --> Result["Information to choose the next processing step"]
```

| Task           | Use                                                         |
| -------------- | ----------------------------------------------------------- |
| List audio layouts | `ffprobe -layouts` |
| Discover sections | `ffprobe -sections` |
| Report streams | `ffprobe -show_streams -of json /input.wav`                 |
| Report format  | `ffprobe -show_format -of json /input.wav`                  |
| Choose fields  | `ffprobe -show_entries format=duration -of json /input.wav` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { ffprobeCommands } from "@poe-platform/safe-bash/commands/ffprobe";

shell.use(ffprobeCommands());
const result = await shell.exec("ffprobe -show_streams -of json /input.wav");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

`-layouts` lists portable individual audio channels and standard channel decompositions, without opening media or reading stdin.

`-sections` prints the section hierarchy, flags, and section names accepted by `-show_entries`, without opening an input file or reading stdin.

Reports include format, streams, chapters, programs, packets, and frames for supported containers. `-show_stream_groups` reports an empty list for the currently supported containers. `-show_log LEVEL` accepts a numeric FFmpeg log level; with `-show_frames`, nonzero levels include empty frame logs because metadata inspection does not run native decoders. `-bitexact` omits descriptive codec and format long names and prints known profile IDs as strings; numeric stream and container facts remain unchanged. It cannot be combined with program or library version reports. Writers include JSON, compact, CSV, default, flat, INI, and XML. `-show_entries` narrows fields and `-select_streams` narrows tracks. MP4 `mdcv` mastering display and `clli` content light metadata retain their original precision in stream side data, after any display matrix. MP4 `sv3d` metadata reports spherical projection, yaw, pitch, roll, cubemap padding, and tiled equirectangular bounds through `-show_entries stream_side_data`. Field names are case insensitive (`format=FORMAT_NAME` emits `format_name`); section names remain case sensitive. `-show_optional_fields never` (or `0`) omits string-valued report fields, including available sizes, positions, sample rates, and frame counts; integer fields such as stream indexes and packet timestamps remain. Stream and format fields keep FFprobe schema order regardless of selection order; missing optional values retain their positions in CSV, compact, and default reports. Selecting subtitle fields (for example, `-show_entries subtitle=pts,media_type`) enables frame reports; subtitle and audio/video frame fields are selected independently. An empty `subtitle=` selection does not enable frame reports. Packet positions describe the actual input representation. ICO packet data preserves PNG bytes and reconstructs BMP headers; packet dumps and hashes follow image directory order. GIF packet dumps and hashes preserve the original frame blocks, including the header in the first packet and the trailer in the last. GIF input option `-ignore_loop` defaults to `1` (one pass); `0` honors the loop count on seekable inputs using bounded reads. Zero loop counts repeat until cancelled or a resource limit is reached. GIF input option `-max_gif_delay` accepts integer hundredths of a second from 0 to 65535; packet and frame reports preserve authored nonzero delays above this maximum, following FFmpeg 7. GIF input option `-min_delay` accepts integer hundredths of a second from 0 to 6000. Packet and frame timing follows FFmpeg 7: nonzero authored delays are preserved, even below this minimum; zero delays become 10 hundredths. `-read_intervals` restricts packet and frame inspection and counts; packet-count intervals such as `%+#10` select packets before frame reordering.

Use `-o /report.json` to write the report to a virtual file instead of stdout. Relative destinations resolve from the shell's working directory; existing files are replaced. Specify the destination only once. The complete report is checked against output limits before the file is opened.

For Ogg audio metadata reports, `-select_streams m:language:eng` (or `a:m:language:eng`) matches each stream's stored comments before `-show_entries` filters the output. `m:language` selects streams that have the tag; keys are case-insensitive and values match exactly.

`-print_filename NAME` replaces only the reported `format.filename`; input reads and media detection still use the original path. An empty name is accepted, and the last replacement wins.

Boolean flags accept `-noNAME` to disable them, with the last occurrence winning: `-unit -nounit` keeps ordinary numeric values, while `-nounit -unit` adds units. This also applies to `-prefix`, `-show_data`, packet/frame counters, and report selections; `-noprivate` and `-noshow_private_data` remain aliases. Options that take values do not accept this prefix. For WAV inputs, `-ignore_length` accepts `0`/`1`, `true`/`false`, `yes`/`no`, and `on`/`off` (case-insensitive). Enabling it reads audio beyond the declared data length. WAV `-max_size` accepts integer sizes and arithmetic with `+`, `-`, `*`, `/`, and parentheses, such as `-max_size "2*256"`. Results must be integers from 0 to 2147483647; expressions are limited to 1024 characters, 128 operations, and 32 levels of nesting. WAV `-max_size` accepts decimal suffixes such as `1K` (1000 bytes) and binary suffixes such as `1Ki` (1024 bytes); the resulting byte count must be an integer from 0 to 2147483647.

Select a writer with `-output_format`, `-of`, or `-print_format`; the last selection wins. Writer option values support FFmpeg single quotes and backslash escapes. For example, `-of "compact=s=\:"` selects a colon separator and `-of "csv=s='|'"` selects a pipe. Compact and CSV separators must decode to one byte. Quoted or escaped colons also work in `string_validation_replacement` values.

Standalone AMR-NB and AMR-WB support packet hex dumps with `-show_data` and hashes with `-show_data_hash sha256`, including each frame header and excluding the file signature. Use `-show_data_hash sha256 -show_entries packet=pos,data_hash -of json /input.amr` to select packet positions and hashes.

`-nofind_stream_info` skips optional audio metadata enrichment while preserving container-provided header information and requested packet/frame reports. `-find_stream_info` enables enrichment (the default); the last flag wins. Both asynchronous and synchronous probing honor this choice.

FLAC, MP3, and WAV probes use retained reads or caller-backed staging for supported metadata and packet/frame requests. Seekable CAF metadata queries skip fixed-size PCM samples, retaining trailing tags and packet-table duration; packet and frame requests still read the payload. Seekable IRCAM queries selecting only `sample_rate`, `channels`, `codec_name`, and `duration_ts` read the 16-byte header and derive duration from file size; automatic detection reads 12 additional bytes. Other IRCAM requests retain the full parser. Seekable NIST SPHERE metadata reports read only the declared header, with explicit `-f nistsphere` or automatic detection; packet, frame, count, and data requests retain the full parser. On seekable AU PCM16 inputs, selecting only `stream=sample_rate,channels` reads the 24-byte header and skips annotations and audio samples, with or without `-f au`. Other AU reports retain the full parser. Ordinary retained FLAC audio metadata queries skip unselected comment values after bounded key lookahead; pictures, chapters, Replay Gain, and layout metadata retain the full media probe. Ogg Opus packet and frame reports enumerate actual audio packets, including pre-skip, final granule trimming, and page positions; packet and frame counts reflect those records. ID3v2 text tags preserve spaces, tabs, and newlines up to the text terminator; ID3v1 fixed-width padding is trimmed. MP3 stdin reads leading ID3v2 metadata; ID3v1 trailer metadata is available only on seekable files. MP3 ID3 artwork is selectable as video, with one packet and frame per picture and matching read counts. MP3 packet reports preserve gapless `Skip Samples` side data from Xing/LAME headers, including encoder delay and terminal padding. Replay Gain tags appear as stream side data for supported FLAC and MP3 inputs; Broadcast WAV exposes its recording metadata. Independent storage caches inherit SafeFS defaults and add their resident pages. Use external backing for large inputs; other formats and readFile-only backends still have buffering paths.

HTTP(S) inputs and HLS/DASH resources require a host-supplied `capabilities.fetch` on the shell. That capability must authorize each requested destination; there is no ambient network fallback. Relative resources resolve against the manifest URL, and downloaded bytes share the input limits. Redirects, URLs containing credentials, and remote concat manifests are rejected. Remote manifests cannot load `file:` resources. Local paths, `file:` inputs, and stdin remain available without networking. Local ffconcat manifests support `stream` declarations and `exact_stream_id` selection. `stream_meta` adds stream tags; source tags take precedence on conflicts. `file_packet_meta` remains attached only to packets.

For fragmented MOV/MP4, `-use_tfdt 1` (the default) prefers TFDT timestamps; `-use_tfdt 0` prefers SIDX timestamps. Both fall back to the available clock when the preferred one is absent. Boolean values `true`/`false`, `yes`/`no`, and `on`/`off` are also accepted.

MOV/MP4 input option `-advanced_editlist` defaults to `1` and replays repeated or reordered edit segments. Set it to `0` to scan the original sample order with the initial edit offset; `-ignore_editlist 1` ignores edit timing and takes precedence. Both accept `0`/`1`, `false`/`true`, `no`/`yes`, and `off`/`on`. MP4 frame reports describe container samples in presentation order without decoding compressed payloads. `pict_type` is absent, unknown pixel formats and channel layouts are omitted, and success does not verify that the payload will decode. Declared AAC layouts, including 5.1 and 7.1, are preserved. For MOV/MP4, `-export_xmp 1` includes the complete `XMP_` payload as `format.tags.xmp`; `0` (the default) omits it. For example, use `ffprobe -export_xmp 1 -show_entries format_tags=xmp -of json /input.mov`.

`-codecs` distinguishes implemented decoding and encoding from container-only stream-copy support. `-decoders` and `-encoders` list the available implementations; `-filters` lists portable audio, video, source, and graph filters. Container support does not imply decoder or encoder support. Seek-dependent fields can be absent on stdin. Reading and traversal honor cancellation and configured byte/media limits; owned sources close on early return or failure.

`-v` and `-loglevel` accept FFmpeg severity names or integer thresholds. Errors appear at level `error` (16) and above; `quiet`, `panic`, and `fatal` suppress them without changing the exit status or `-show_error` report. The last specified threshold wins. The `level` flag adds severity labels; `repeat` is accepted (each diagnostic is emitted once).

`-show_program_version`, `-show_library_versions`, and `-show_versions` provide structured build identity without an input file. The compatibility identity is `7.1-safe-bash`; the native-library list is empty because this runtime uses portable AST readers. `-show_pixel_formats` describes the raw-video layouts accepted by this command (`yuv420p` and `rgb24`). These reports support the same writers and `-show_entries` field selection as media reports.

Headerless raw video requires `-f rawvideo -video_size WIDTHxHEIGHT`. `r_frame_rate` and `time_base` retain the declared clock; `avg_frame_rate` follows FFmpeg’s default probing estimate, including rounding to a nearby standard rate when enough packets are observed. It remains `0/0` when probing does not collect an average. Stdin inputs (`-` or `pipe:0`) omit stream and format duration and format size, and report the nominal frame bitrate. Seekable files retain duration and size; a partial final packet does not count as a frame. Its pixel format defaults to `yuv420p`; use `-pixel_format rgb24` for packed RGB. Both formats support packet and frame inspection, including odd-sized YUV420P images. Stream `coded_width` and `coded_height` match the requested dimensions, including odd sizes. `-framerate` accepts positive integers, decimals such as `25.5`, slash fractions such as `30000/1001`, colon ratios such as `25:1`, and the FFmpeg aliases `pal`, `qpal`, `spal` (25 fps), `ntsc`, `qntsc`, `sntsc` (30000/1001 fps), `film` (24 fps), and `ntsc-film` (24000/1001 fps).

PNG frame reports include plain and zlib-compressed text metadata. Use `-show_entries frame=width,height:frame_tags=Title` to select a tag; decompression honors the configured CPU and memory limits.

Image inputs default to 25 fps. For numbered inputs, `-start_number 5` starts the five-candidate search at frame 5 (the default is 0), then reads consecutive frames until the first gap. For example, use `-f image2 -start_number 5 -show_packets shot%03d.png` for a sequence beginning with `shot005.png`. `-ts_from_file 2` preserves exact nanosecond file timestamps as JSON integers for packets, frames, and stream starts; time strings retain six decimal places. `-ts_from_file 1` uses whole seconds. JPEG frame side data reports the byte size of complete embedded ICC profiles, including split APP2 segments; select it with `-show_entries frame_side_data=side_data_type,size`. Automatically detected PNG, JPEG, TIFF, PPM, QOI and EXR inputs report the first frame’s `pkt_pos` as `"0"`; explicit `-f image2` omits that field. BMP format reports use `bmp_pipe` / `piped bmp sequence` for automatic detection and `-f bmp_pipe`; explicit `-f image2` retains `image2` / `image2 sequence`. Use `-framerate 30000/1001` to set stream and packet/frame timing for a literal image, a numbered sequence, or `-f image2pipe` input on stdin.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
