# soxi

Inspect audio files before processing them. Read duration, sample rate, channel count, bit depth, bitrate, or comments as a summary or a single script-friendly value.

```mermaid
flowchart LR
    Input["Audio file"] --> Command["soxi"]
    Command --> Output["Audio properties"]
```

| Task                     | Command                 |
| ------------------------ | ----------------------- |
| Read a summary           | `soxi recording.wav`    |
| Read sample rate         | `soxi -r recording.wav` |
| Read duration in seconds | `soxi -D recording.wav` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { soxiCommands } from "@poe-platform/safe-bash/commands/soxi";

shell.use(soxiCommands());
const result = await shell.exec("soxi recording.wav");
console.log(result.stdout);
```

## Behavior and limits

Inspection supports WAV, MP3, FLAC, Vorbis/Opus Ogg and M4A containers. It does not transcode audio or launch native tools. The same inspection flags are available through `sox --i`.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
