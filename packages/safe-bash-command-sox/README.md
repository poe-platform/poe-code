# sox

Prepare a WAV recording for the next audio step. `sox` can trim an excerpt, resample it, change gain, or combine recordings, so a script can produce the required clip without a manual audio-editing session.

Use it for sample preparation, channel adjustments, or simple generated tones within the virtual workspace.

```mermaid
flowchart LR
    Need["WAV recording needing an edit"] --> Action["sox: trim, resample, or combine"]
    Action --> Result["Audio prepared for the next step"]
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

Audio effects operate on WAV PCM. WAV output retains the first input’s tags, bit depth, and integer or floating-point encoding unless output `-b` or `-e` options override the format. Inspection also supports AIFF/AIFC, AU, MP3, FLAC, Vorbis/Opus Ogg and M4A, but compressed transcoding is unsupported. `sox --i -e` reports sample encoding; `-T` totals `-s`, `-d`, or `-D` across files. The last information flag selects the value. Default reports include file size and sample encoding. Defaults bound input/output to 32 MiB each and interleaved samples to 4,194,304.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
