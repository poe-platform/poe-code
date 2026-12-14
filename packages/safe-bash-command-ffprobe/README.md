# ffprobe

Inspect media containers and streams without decoding an entire playback session. Extract metadata as JSON or other structured reports for indexing and validation.

```mermaid
flowchart LR
    Input["Audio or video file"] --> Command["ffprobe"]
    Command --> Output["Container and stream metadata"]
```

| Task           | Use                                                         |
| -------------- | ----------------------------------------------------------- |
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

Reports include format, streams, chapters, programs, packets, and frames for supported containers. Writers include JSON, compact, CSV, default, flat, INI, and XML. `-show_entries` narrows fields and `-select_streams` narrows tracks. Packet positions describe the actual input representation.

FLAC, MP3, and WAV probes use retained reads or caller-backed staging for supported metadata and packet/frame requests. Replay Gain tags appear as stream side data for supported FLAC and MP3 inputs; Broadcast WAV exposes its recording metadata. Independent storage caches inherit SafeFS defaults and add their resident pages. Use external backing for large inputs; other formats and readFile-only backends still have buffering paths.

Container support does not imply decoder or encoder support. Seek-dependent fields can be absent on stdin. Reading and traversal honor cancellation and configured byte/media limits; owned sources close on early return or failure.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
