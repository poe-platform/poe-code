# soxi

Check an audio file’s properties before choosing how to process it. `soxi` reports duration, sample rate, channels, and other metadata, giving a workflow the facts needed to select an excerpt or decide whether conversion is needed.

Request a single value when another command needs it, or a summary when a person is investigating the file.

```mermaid
flowchart LR
    Need["Audio file with unknown properties"] --> Action["soxi: inspect duration and format"]
    Action --> Result["Values for planning the next audio step"]
```

| Task                     | Command                 |
| ------------------------ | ----------------------- |
| Read a summary           | `soxi recording.wav`    |
| Read sample rate         | `soxi -r recording.wav` |
| Read duration in seconds | `soxi -D recording.wav` |
| Read sample encoding | `soxi -e recording.wav` |
| Read sample precision | `soxi -p recording.wav` |
| Total duration in seconds | `soxi -TD first.wav second.wav` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { soxiCommands } from "@poe-platform/safe-bash/commands/soxi";

shell.use(soxiCommands());
const result = await shell.exec("soxi recording.wav");
console.log(result.stdout);
```

## Behavior and limits

Run `soxi` without arguments to print usage and exit successfully, just like `soxi --help`.

Inspection supports WAV, AIFF/AIFC, AU, VOC, MP3, FLAC, Vorbis/Opus Ogg and M4A containers. It does not transcode audio or launch native tools. WAV inspection includes PCM, IEEE float, A-law, mu-law, Microsoft ADPCM and IMA ADPCM. The default report includes precision, sample encoding, annotations, and the detected format when it differs from the filename extension. Known lengths include duration and CDDA sectors, with file size and bitrate for file operands; multiple files include a total duration. Padded extensible WAV samples are rejected, as in SoX 14.4.2. VOC reports unknown duration without expanding repeat loops. `-a` prints original FLAC and Ogg annotation records in order, preserving tag spelling and repeated fields; unannotated inputs produce no output. Multiple information flags select the last one; `-T` totals samples (`-s`) or duration (`-d`, `-D`). `-p` reports estimated precision, which can differ from the storage width reported by `-b` (32-bit floating point has 25-bit precision). `-V` increments verbosity; an attached level such as `-V0` sets it. Zero suppresses file diagnostics while retaining failure status; native codec debug traces are not emitted. `--` ends option parsing so filenames can begin with `-`. The same inspection flags are available through `sox --i`.

Each successful file is reported immediately; unreadable or unsupported file operands add to the exit status without dropping earlier output or skipping later operands. M3U and PLS playlists resolve relative entries beside the playlist and may include nested playlists. All reads share the configured byte and file limits. As in SoX, a failed audio entry stops its playlist, while later command-line operands still run.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
