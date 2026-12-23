# Sox Wasm for Safe Bash

Generate, trim, resample, and apply audio effects using upstream SoX.

| Command | Use |
| --- | --- |
| `sox` | Audio synthesis, effects, and file conversion |
| `soxi` | Audio format, duration, channel, and sample information |

```ts
import { soxCommands, preloadSoxWasm } from "@poe-platform/safe-bash-command-sox-wasm";

await preloadSoxWasm();
shell.use(soxCommands({ replace: true }));
await shell.exec('sox -r 8000 -n /tone.wav synth 0.1 sine 440');
const result = await shell.exec('soxi /tone.wav');
console.log(result.stdout);
```

Register with an existing Safe Bash shell. `replace: true` replaces commands with
matching names; omit it when those names are not registered. Individual
`create<Name>Command` factories and `createSoxCommands` are also exported.

The runtime is built from the official SoX 14.4.2 source release with pinned
checksums. Small source patches adapt piped and temporary-file I/O, keep MP3 decoding independent of duration hints, and remove incorrect purity annotations from version initialization. It runs on Node.js, Bun, browsers and Web Workers through the Safe Bash Wasm worker runtime.
No host executable or third-party Wasm distribution is required. Upstream and
library licenses are included in `dist/runtime/THIRD_PARTY_LICENSES.txt`.

`downsample [FACTOR]` keeps every Nth frame (default 2), including a final partial group. Set the output rate explicitly to avoid SoX’s automatic resampling: `sox in.wav -r 4000 out.wav downsample 2` selects frames 0, 2, 4, … from an 8000 Hz input. Factors must be integers from 1 through 16384; factor 1 leaves samples unchanged.

AIFF copies retain the instrument's MIDI note, key range, and active sustain/release loops with valid marker references. For example, `sox -D in.aiff out.aiff` preserves the PCM and loop coordinates; `gain -6` and `reverse` also retain those coordinates. Standalone markers and disabled-loop instruments are omitted. Arbitrary marker names, detune, velocity, and gain metadata are not retained. Loop coordinates are not retimed after duration changes.

Includes built-in SoX formats such as WAV, AIFF, and raw PCM, plus FLAC 1.5.0, Ogg Vorbis, MP3 encoding with LAME and decoding with libmad, and PNG spectrograms. `soxi -t clip.ogg` and `sox --i -t clip.vorbis` report `vorbis`. Audio devices, dynamically loaded plugins and Opus are not included. This build has no host audio access. Piped input detects headers such as WAV, AIFF, FLAC, and Ogg Vorbis, so `cat input.wav | soxi -` and `sox - output.flac` work without an input type. MP3 stdin needs an explicit type: `cat input.mp3 | sox -t mp3 - output.wav`. Encode with `sox input.wav -C 128 output.mp3` (128 kbit/s) or `-C -4` (variable bitrate). MP3 inspection uses positive ID3 `TLEN` milliseconds for duration, sample counts, bitrate, and totals without printing the tag as a comment. MP3 decoding retains encoder delay and padding; it is not gapless or truncated by `TLEN`. Specify headerless input explicitly, for example `sox -t s16 -r 8000 -c 1 - output.wav`. Effects such as `reverse` use virtual temporary files in `TMPDIR` (the working directory by default); `--temp` overrides this location.

`soxi`, `soxi --help`, and `soxi -h` print the same compact usage and exit
successfully without opening stdin or starting an audio worker.
Valid inspection options with no files, such as `soxi -r` or `sox --i -a`, also
finish without an audio worker. Empty `-Ts` and `-TD` totals print `0.000000`;
`-Td` prints `00:00:00.00`.
`sox --i -h` and `sox --i --help` print a warning on stderr and inspection usage
on stdout, then exit with status 1 without reading input or starting a worker.
Audio invocations use a disposable worker and the supplied SafeFS filesystem.
Binary stdin/stdout, exit statuses, and cancellation are preserved. `fir` and `fir -` read whitespace-separated coefficients from stdin; inline coefficients also work. FIR invocations stage file writes within the memory and file budgets, preserving existing outputs when coefficient reads, filtering, or cancellation fail. AU annotations
retain UTF-8 text in `soxi -a`, `sox --i -a`, and full reports; output limits count
encoded bytes, including the final newline. MP3 inspection uses libid3tag to display
title, artist, album, track, year, genre, and disc fields while omitting non-display
ID3 fields and preserving the source tags. `limits`
accepts `memoryBytes`, `maxInputBytes`, `maxOutputBytes`, `maxFileBytes`,
`maxOpenFiles`, `maxOperations`, and `timeoutMs`. Defaults include a 256 MiB Wasm
memory ceiling, 512 MiB I/O and file-write budgets, 64 open files, one million
filesystem operations, and a five-minute deadline. Wasm memory reservations
participate in the shell budget; worker JavaScript heap and compiled code need a
host process memory limit.

Preload trusted assets before sealing host filesystem access. Uses the same upstream build in Node, Bun, browsers and browser Web Workers.
Browser hosts must serve the runtime assets, enable cross-origin isolation
(`Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`),
and permit `blob:` workers in their content security policy.
