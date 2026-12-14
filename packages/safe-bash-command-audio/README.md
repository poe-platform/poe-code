# Audio commands

Inspect audio tracks and transform WAV audio from one Safe Bash plugin. Generate tones, apply effects, and read stream metadata without installing audio executables.

```mermaid
flowchart LR
    Input["Audio files"] --> Command["Audio commands"]
    Command --> Output["Metadata or WAV audio"]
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
