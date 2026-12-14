# sox

Edit WAV audio and generate simple tones in your virtual workspace. Trim clips, resample, mix channels, adjust gain, or concatenate recordings.

```mermaid
flowchart LR
    Input["WAV audio or tone settings"] --> Command["sox"]
    Command --> Output["Edited WAV audio"]
```

| Task               | Command                                      |
| ------------------ | -------------------------------------------- |
| Trim and normalize | `sox input.wav output.wav trim 1 2 norm -3`  |
| Join recordings    | `sox first.wav second.wav joined.wav`        |
| Generate a tone    | `sox -r 8000 -n tone.wav synth 0.5 sine 440` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { soxCommands } from "@poe-platform/safe-bash/commands/sox";

shell.use(soxCommands());
const result = await shell.exec("sox input.wav output.wav trim 1 2 norm -3");
console.log(result.stdout);
```

## Behavior and limits

Audio effects operate on WAV PCM. Inspection also supports MP3, FLAC, Vorbis/Opus Ogg and M4A, but compressed transcoding is unsupported. Defaults bound input/output to 32 MiB each and interleaved samples to 4,194,304.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
