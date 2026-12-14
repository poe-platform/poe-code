# Audio commands

Give a media workflow the tools to inspect recordings and prepare WAV audio in the same virtual workspace. Generate a sample tone, examine its channels and sample rate, then apply supported effects without moving files into a separate audio application.

The plugin combines `ffprobe`, `sox`, and `soxi`, so inspection and PCM processing are available from one registration.

```mermaid
flowchart LR
    Input["A recording or a tone to generate"] --> Action["Inspect properties and apply PCM effects"]
    Action --> Result["Audio ready for the next processing step"]
```

| Task                     | Use                                           |
| ------------------------ | --------------------------------------------- |
| Generate a tone          | `sox -r 8000 -n /tone.wav synth 0.1 sine 440` |
| Inspect streams          | `ffprobe -of json -show_streams /tone.wav`    |
| Inspect audio properties | `soxi /tone.wav`                              |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { audioCommands } from "@poe-platform/safe-bash/commands/audio";

shell.use(audioCommands());
await shell.exec("sox -r 8000 -n /tone.wav synth 0.1 sine 440");
const result = await shell.exec("ffprobe -of json -show_streams /tone.wav");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

The plugin composes `ffprobe`, `sox`, and `soxi`. WAV effects and synthesis use PCM audio; inspection also accepts supported MP3, FLAC, Ogg, and M4A containers. This composition does not add compressed transcoding.

Pass frontend settings through `ffprobe` and `sox` options. Register the individual plugins if another media plugin already owns `ffprobe`, or use explicit replacement. Default audio limits include 32 MiB input/output, 4,194,304 interleaved samples, and 64 input files; synchronous DSP is bounded by samples and work units.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
