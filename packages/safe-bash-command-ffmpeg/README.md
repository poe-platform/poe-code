# ffmpeg

Transform supported media inside the virtual filesystem. Use familiar ffmpeg-style inputs, filters, and output options for the portable image, audio, and video profiles.

```mermaid
flowchart LR
    Input["Media files and operations"] --> Command["ffmpeg"]
    Command --> Output["Transformed media"]
```

| Task                      | Use                                                     |
| ------------------------- | ------------------------------------------------------- |
| Select an input           | `ffmpeg -i /input.wav /output.wav`                      |
| Generate a tone           | `ffmpeg -f lavfi -i sine=r=8000:d=0.25:f=400 /tone.wav` |
| Choose overwrite behavior | `ffmpeg -y -i /input.wav /output.wav`                   |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { ffmpegCommands } from "@poe-platform/safe-bash/commands/ffmpeg";

shell.use(ffmpegCommands());
const result = await shell.exec("ffmpeg -i /input.wav /output.wav");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

The portable implementation supports defined container, codec, stream-copy, image, raw-video, subtitle, and PCM-processing profiles. Capability depends on the selected input, codec, filter, and output combination; it is not a replacement for every native FFmpeg build. Unsupported operations fail explicitly rather than starting a host executable.

Files and streams stay in the supplied virtual filesystem. Configure resource limits for input/output bytes, pixels, frames, samples, and processing work. Use [ffprobe](../safe-bash-command-ffprobe/README.md) to inspect input streams before choosing a conversion. For an explicit external media engine, see [media](../safe-bash-command-media/README.md).

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
