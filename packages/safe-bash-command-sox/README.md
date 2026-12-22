# sox

`sox in.wav -b 8 -X out.wav` reverses the bits within each PCM sample byte in WAV output, preserving headers, metadata, and padding. For example, byte `0x12` becomes `0x48`. Input bit reversal and non-PCM output are unsupported.

Prepare an audio recording for the next audio step. `sox` can trim an excerpt, resample it, change gain, or combine recordings, so a script can produce the required clip without a manual audio-editing session.

`sox in.wav -B out.wav` writes big-endian RIFX/WAVE PCM or floating-point audio, including big-endian header fields and samples. Output size and conversion work remain bounded by the configured limits.

`sox --plot off in.wav out.wav` processes audio normally without emitting a plotting script. `--plot=off` also works; other plot modes are unsupported.

`sox --replay-gain off in.wav out.wav` disables replay gain adjustment, preserving sample levels even when the input has replay gain tags. `--replay-gain=off` also works; track and album gain modes are unsupported.

`--buffer BYTES` and `--input-buffer BYTES` accept integer sizes greater than 16 within the configured byte limits. The input-specific size overrides `--buffer` for input in either order. These compatibility hints keep whole-file processing and existing audio limits; they do not promise native streaming performance.

`sox --no-clobber input.wav output.wav` creates a new output and refuses to replace an existing virtual file without prompting or reading stdin. Virtual `SOX_OPTS` supplies default processing options before explicit command arguments: `SOX_OPTS=--no-clobber sox --clobber input.wav output.wav` permits replacement. Quotes and escapes group arguments without shell expansion. Environment options are limited to 64 KiB and 4096 tokens and share the input/work budgets; device environment variables do not enable host devices.

Use it for sample preparation, equalization, tempo and pitch changes, silence removal, compression, reverberation, channel adjustments, and generated tones within the virtual workspace. PCM WAV output above 16 bits or two channels includes an extensible header with SoX speaker assignments and the final frame count. Mono/stereo 8/16-bit PCM keeps its classic header. Quiet mode (`-q` or `--no-show-progress`) copies audio without progress text and still reports errors. `sox -V1 input.wav output.wav` copies audio silently while retaining error diagnostics.

```mermaid
flowchart LR
    Need["Recording needing an edit"] --> Action["sox: trim, resample, or combine"]
    Action --> Result["Audio prepared for the next step"]
```

| Task                       | Command                                                                     |
| -------------------------- | --------------------------------------------------------------------------- |
| Show trim syntax           | `sox --help-effect trim` (also `--help-effect=trim`; no audio is read)       |
| Show WAV capabilities      | `sox --help-format wav` (also `--help-format=wav`; no audio is read)         |
| Trim and normalize         | `sox input.wav output.wav trim 1 2 norm -3`                                 |
| Reduce gain                | `sox input.wav output.wav gain -6`                                          |
| Add overdrive              | `sox input.wav output.wav overdrive 20 0`                                  |
| Shape the spectrum         | `sox input.wav output.wav highpass 80 equalizer 1k 1q 3 lowpass 6k`         |
| Change tempo or pitch      | `sox input.wav output.wav tempo 1.25 pitch -100`                            |
| Remove silence             | `sox input.wav output.wav silence 1 0.1 1% -1 0.1 1%`                       |
| Compress and add reverb    | `sox input.wav output.wav compand 0.01,0.2 -60,-60,-20,-30,0,-10 reverb 30` |
| Mix weighted channels      | `sox input.wav output.wav remix 1v0.7,2v0.3`                                |
| Delay the first channel    | `sox input.wav output.wav delay 1s`                                         |
| Insert silence             | `sox input.wav output.wav pad 0.2@1 0.1@-0.5`                            |
| Keep multiple excerpts     | `sox input.wav output.wav trim 1 =2 =4 =5`                                  |
| Resample at high quality   | `sox input.wav output.wav rate -h 16000`                                    |
| Repeat a recording         | `sox input.wav output.wav repeat 2`                                         |
| Join recordings            | `sox first.wav second.wav joined.wav`                                       |
| Mix recordings             | `sox -m music.wav voice.wav mixed.wav`                                      |
| Merge mono into stereo     | `sox -M left.wav right.wav stereo.wav`                                      |
| Balance inputs             | `sox -m -v 0.25 music.wav -v 0.75 voice.wav mixed.wav`                      |
| Split into 30-second clips | `sox input.wav clip%2n.wav trim 0 30 : newfile : restart`                   |
| Generate a tone            | `sox -r 8000 -n tone.wav synth 0.5 sine 440`                                |
| Sweep stereo channels      | `sox -r 8000 -n sweep.wav synth 1 sine 200:1000 sine 1000:200`              |
| Generate noise             | `sox -r 8000 -n noise.wav synth 1 pinknoise`                                |
| Inspect channel levels     | `sox input.wav -n stats`                                                    |

`dither` without options preserves WAV PCM when output precision does not decrease, including PCM16 → PCM16 after `trim`. Output precision above 24 bits also skips dithering, as in SoX 14.4.2. Sample-changing effects conservatively use 32-bit precision. Precision-reducing dithering, noise shaping, and dither options remain unsupported.

`sox --temp . in.wav out.wav` (also `--temp=.`) accepts a temporary-directory hint. Processing stays bounded in memory and creates no temporary files; the option never accesses a host directory or enables disk spilling.

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { soxCommands } from "@poe-platform/safe-bash/commands/sox";

shell.use(soxCommands());
const result = await shell.exec("sox input.wav output.wav trim 1 2 norm -3");
console.log(result.stdout);
```

## Behavior and limits

`sox '*.wav' joined.wav` expands quoted input wildcards inside the virtual filesystem and concatenates matches in lexical order. Input patterns support `*`, `?`, bracket sets/ranges, and backslash escapes in directory components; hidden names require an explicit leading dot. `--no-glob` selects the next input literally. Output filenames remain literal. Unmatched patterns retain their original name and fail if that file is absent. Traversal and expansion share the input-byte and work budgets; matches count toward the file limit before audio reads.

`--single-threaded` and `--multi-threaded` are accepted as compatibility hints. Both preserve the same audio output and resource limits; they do not start host threads or promise parallel processing.

`sox in.wav -x out.wav` writes samples in the opposite of the platform’s native byte order: RIFX PCM on little-endian platforms, RIFF PCM on big-endian platforms. `-x` applies to the next file and also selects byte order for raw PCM input.

`sox in.wav --comment-file comment.txt out.wav` reads comments from a virtual file; `--comment-file=FILE` is also accepted. WAV output preserves the audio samples and omits comments, matching SoX. Missing files fail before output is written. Comment files share the input byte, file-count, and work limits with audio and effects files.

`sox in.wav --add-comment hello out.wav` accepts an output comment while preserving the audio. `--add-comment=hello`, empty comments, and repeated comments are accepted. As in SoX 14.4.2, WAV output does not store comments. This option currently requires WAV output; comment text shares the input byte and work limits.

`sox in.wav --comment hello out.wav` accepts an output comment while preserving the audio samples. `--comment=hello` and empty comments also work. As in SoX 14.4.2, this WAV output contains no comment metadata. Comment bytes share the input and work budgets; comment persistence in other formats is unsupported.

`--endian little` (also `--endian=little` or `-L`) selects little-endian samples for the next file. WAV output uses RIFF/WAVE with little-endian PCM; the option is also accepted before a RIFF input.

`--effects-file FILE` (also `--effects-file=FILE`) loads effects from a virtual text file, replacing effects supplied on the command line. For example, a file containing `trim 1s 1s` followed by a newline selects the second sample with `sox --effects-file effects.txt in.wav out.wav reverse`; the CLI `reverse` is discarded. Each nonempty line starts an effect chain; quoted arguments are supported. Files must end in a newline, are capped at 64 KiB and 4096 expanded tokens, and share the input file, byte, and work budgets with audio processing.

`--ignore-length` applies to the next input: `sox --ignore-length in.wav out.wav` reads WAV audio through the actual EOF, ignoring the declared data length. It also works with chunked stdin (`--ignore-length -t wav -`). Only complete sample frames are emitted; an incomplete final frame is discarded. Input bytes, decoded samples, processing work, and output remain bounded by the usual limits.

`-S` (or `--show-progress`) reports each input’s sample rate and channel count, then the final output sample count and completion on stderr. Reporting happens once after virtual output writes complete; file output leaves stdout empty.

`--clobber` explicitly allows replacing an existing output file in the virtual workspace without prompting or reading stdin. This is also the default behavior.

`noisered [PROFILE [AMOUNT]]` supports silent mono audio, with a 1025-bin `Channel 0:` profile from a virtual file (or stdin) and an amount from 0 to 1, defaulting to `.5`. It follows SoX 14.4.2's half-window drainage: 1280 silent frames at 8000 Hz produce 256 silent frames, preserving the sample rate. Profile reads, parsing, live samples, and output obey the command budgets. Nonzero audio and multiple channels are rejected; noise-gate smoothing and overlapping nonzero windows remain unsupported.

`sinc -FREQUENCY` applies a linear-phase Kaiser-windowed low-pass filter with the default 120 dB attenuation and 5% Nyquist transition width. Frequencies accept Hz or `k` (for example, `sinc -2k`) and must be positive and below Nyquist. Channels are independent; zero-padded edges retain the original frame count and sample rate. The exact eight-frame silent 8000 Hz case with `sinc -2000` and the one-frame half-Nyquist gain are verified. High-pass/band filters and custom tap, phase, or attenuation options are unsupported; general passband/stopband parity remains unverified. Tap setup, input/output storage, convolution work, and output bytes are bounded before filter allocation, with cancellation during setup and processing.

`hilbert [-n TAPS]` applies a centered Blackman-windowed Hilbert FIR, preserving sample rate and frame count with zero-padded edges. Explicit tap counts must be odd, from 3 to 32767; the default follows the input sample rate. For example, `sox in.wav -b 32 out.wav trim 0 5s hilbert -n 5` maps the five-frame impulse `[0, 0, .25, 0, 0]` to `[0, -.05411268065124442, 0, .05411268065124442, 0]`. Filter setup and convolution share the sample/work budgets and cancellation checks. This exact fixture does not establish full spectral parity.

`spectrogram -r [-x WIDTH] [-y HEIGHT] [-o PNG]` writes a raw indexed PNG for silent mono audio, preserving the audio samples. For example, `sox in.wav -b 32 out.wav trim 0 8000s spectrogram -x 100 -y 64 -r -o spectrum.png` produces a uniform black image without axes. Width defaults to 800 (range 100–200000), height to 513 (range 64–1200), and the output to `spectrogram.png`; `-o -` writes PNG to stdout. Image storage, scanning, and encoding share the sample/work budgets, and PNG/WAV outputs share byte/file limits. Nonzero audio, multiple channels, and other display options are unsupported. Exact column rounding and nonzero FFT/window palettes remain unverified; compressed PNG bytes need not match libpng.

`noiseprof [FILE]` passes digital silence through unchanged and writes a SoX profile with 1,025 zero-valued bins per channel to a virtual file (or stdout when FILE is omitted or `-`). For example, `sox silence.wav -b 32 out.wav noiseprof profile.txt`. Non-silent input is explicitly unsupported; this bounded subset does not establish general spectral profiling parity. Profile storage, scanning, and formatting share the sample/work limits, and profile and audio outputs share the byte/file limits. Both outputs are prepared before any file is written.

`sox --version` reports the Safe Bash implementation's SoX 14.4.2 compatibility subset without reading audio or accessing files. `sox --help` lists supported options and effects.

`-R` accepts repeatable mode: `sox -R in.wav out.wav` preserves PCM16 samples and produces identical WAV bytes on repeated copies. The conversion already writes no timestamps. This copy behavior does not establish upstream seeded noise or dither parity.

Audio effects decode WAV (PCM, IEEE float, G.711, IMA/MS ADPCM), raw PCM, AIFF/AIFC, AU, FLAC, MP3, and Ogg Vorbis. Output supports WAV, raw PCM, AIFF, AU, FLAC, MP3, and Ogg Vorbis; the filename extension or `-t` selects the container. Raw input requires `-r`; `-c`, `-b`, and `-e` describe its layout (mono signed 16-bit by default), and `-L`/`-B` select byte order. Format options also accept `--type`, `--rate`, `--channels`, `--bits`, and `--encoding`, with separate values or `=VALUE`; encoding names include `signed`, `unsigned`, and `float`. For example, `sox -t raw -r 8000 -b 16 -e signed-integer input.raw output.flac`. WAV output retains the first input’s tags, bit depth, and integer or floating-point encoding unless output `-b` or `-e` options override the format. FLAC input retains its lossless signal precision by default: `sox -D input24.flac out.wav` and `sox -D input24.flac out.flac` preserve 24-bit samples; an output `-b` still overrides the bit depth. Inspection also supports AIFF/AIFC, AU, VOC, MP3, FLAC, Vorbis/Opus Ogg and M4A, while effects support the codecs listed above. Lossy MP3/Vorbis conversion can introduce encoder delay and quantization differences. `sox --i` and `sox --info` inspect audio when used as the first argument. `sox --i -e` reports sample encoding; `-T` totals `-s`, `-d`, or `-D` across files. The last information flag selects the value. `-a` prints original FLAC and Ogg annotation records in order, preserving tag spelling and repeated fields; unannotated inputs produce no output. Default reports include signal precision, sample encoding, annotations, and the detected format when it differs from the filename extension. Known lengths include duration and CDDA sectors, with file size and bitrate for file operands; multiple files include a total duration. Padded extensible WAV samples are rejected, as in SoX 14.4.2. VOC inspection leaves duration unknown and does not expand repeat loops. Defaults bound input/output to 32 MiB each and interleaved samples to 4,194,304.

`--combine` selects `concatenate` (default), `sequence`, `mix` (`-m`), `mix-power`, `merge` (`-M`), or `multiply` (`-T`). Mix balances inputs by 1/N, and mix-power by 1/√N, unless any input has an explicit `-v`/`--volume` factor. Shorter parallel inputs are padded with silence; merge preserves each input channel. Inputs need matching sample rates except in sequence mode. Concatenation also requires matching channel counts; errors identify each mismatch separately before writing output. Sequence reopens the output on rate/channel changes, replacing an ordinary output file; use numbered output when retaining separate segments.

Separate effect chains with `:`. A terminating effect such as `trim` or `silence` should come first so subsequent chains receive the remaining input. `: newfile :` starts a numbered output (`out001.wav` by default; `%n` and `%2n` use at least two digits, while `%1n` and `%4n` keep their explicit widths), and `: restart` repeats the chains. Output files share byte, sample, work, and file-count limits; a restart must consume input. `--norm[=DB]` normalizes output and `-G`/`--guard` protects DSP headroom; explicit gain can still clip. PCM output is deterministic without automatic dither, so `-D`/`--no-dither` is accepted.

Effect syntax follows SoX 14.4.2. `bend` with no arguments preserves samples, sample rate, channels, and duration. Bend curves and frame/oversampling options are unsupported. `stretch [FACTOR]` accepts only factor 1 (the default), preserving samples, sample rate, channels, and duration. Other factors and window options are unsupported. `repeat [COUNT]` appends COUNT copies of the input (default 1); `repeat 0` leaves it unchanged. Counts must be finite nonnegative integers. Repeated audio shares the sample and work budgets, and WAV output size is checked before expansion. `rate` supports `-q`, `-l`, `-m`, `-h` (default), and `-v`, with rates in Hz or `k` (for example, `rate -h 16k`). Medium and higher qualities also accept minimum (`-M`), intermediate (`-I`), linear (`-L`), or numeric (`-p 0–100`) phase; bandwidth (`-b 74–99.7`), steep filtering (`-s`), and aliasing above the passband (`-a`). Quick mode uses cubic interpolation; the other modes use a Kaiser-windowed FIR. Phase changes use cepstral filtering, with a separate interpolation stage for fractional upsampling. Recorded SoX 14.4.2 impulse and tone cases cover presets, overrides, and fractional conversions; general staged conversions can still differ at filter edges. `tempo` supports quick search (`-q`), music/speech/linear profiles (`-m`/`-s`/`-l`), and segment/search/overlap durations. `gain` accepts a dB adjustment, `-n` normalization, or `-l [DB]` soft limiting before output quantization. For example, `gain -l 6.020599913279624` maps samples of ±0.75 to approximately ±0.857142857 while preserving rate, duration, and channel order. Limiting shares the existing gain buffers and resource budgets; combining `-l` with `-h` is rejected. `band FREQUENCY [WIDTH]` applies a pitched-audio resonator with independent channel state and no tail. Width defaults to half the center frequency and accepts Hz (`h`, or no suffix), kHz (`k`), Q (`q`), or octaves (`o`). Noise scaling (`band -n`) is unsupported. The four-frame 8 kHz impulse at `band 2000 2000h` is verified against SoX 14.4.2; this does not establish full effect parity. `allpass FREQUENCY WIDTH` applies a two-pole all-pass filter independently to each channel, preserving the frame count without adding a tail. The `-1` and `-2` alternative allpass forms are unsupported. `bandreject FREQUENCY WIDTH` removes a frequency band using a two-pole filter, with widths defaulting to Hz and no added tail. Its four-sample impulse at 8000 Hz is verified against SoX 14.4.2; broader spectral parity remains unverified. `bandpass [-c] FREQUENCY WIDTH` applies a two-pole bandpass without extending the recording; widths default to Hz, and `-c` selects constant skirt gain. The 8000 Hz four-sample impulse is verified against SoX 14.4.2; broader spectral parity remains unverified. Filters accept frequency suffix `k` and widths in Q, Hz (`h`/`k`), or octaves (`o`); highpass and lowpass support one or two poles.

`riaa` applies vinyl playback equalization at 44.1, 48, 88.2, or 96 kHz, with no arguments or added tail. Each channel has independent fixed filter state. The four-frame 44.1 kHz impulse is verified against SoX 14.4.2; broader spectral parity remains unverified.

`deemph` removes CD/DAT pre-emphasis at 44100 or 48000 Hz, takes no arguments, and preserves the frame count without adding a tail. The four-frame 44.1 kHz impulse is verified against SoX 14.4.2; broader spectral parity remains unverified.

`treble GAIN [FREQUENCY [WIDTH]]` applies a high-shelf filter independently to each channel without adding a tail. Frequency defaults to 3000 Hz and width to `0.5s`; widths accept slope (`s`, or no suffix), Q (`q`), Hz (`h`/`k`), and octaves (`o`). The four-frame 8 kHz impulse for `treble 6 2000 1q` is verified against SoX 14.4.2; broader spectral parity remains unverified.

`fir COEFFICIENT COEFFICIENT ...` applies finite inline FIR taps independently to each channel, with centered alignment, zero-padded edges, and the original frame count. For example, `fir 0 .5 0` halves every sample. Coefficient files and stdin coefficients are unsupported. Tap storage and convolution work share the audio budgets. Exact short power-of-two cases are verified; broader spectral parity remains unverified.

`biquad b0 b1 b2 a0 a1 a2` applies custom second-order filter coefficients independently to each channel, normalized by nonzero `a0`. Coefficients must be finite. It preserves the frame count without adding a tail; exact gain and short recursive impulse cases are verified, not full spectral parity.

`bass GAIN [FREQUENCY [WIDTH]]` boosts or cuts low frequencies in dB, with a default frequency of 100 Hz and width of 0.5 slope. Widths accept slope (`s`, the default), Q (`q`), Hz (`h`/`k`), or octaves (`o`). Each channel uses fixed filter state and retains its frame count. The four-sample 8000 Hz impulse is verified against SoX 14.4.2; broader spectral parity remains unverified.

`earwax` adds headphone spatial cues to stereo audio at 44100 Hz using a fixed 64-tap interleaved FIR. It takes no arguments and preserves the frame count without a tail. Exact short PCM fixtures are verified against SoX 14.4.2; broader spectral parity remains unverified.

`tremolo SPEED [DEPTH]` varies amplitude with a sine wave, starting at full volume. Speed is in Hz, from zero to Nyquist; depth is greater than zero and at most 100 percent (default 40). It preserves the rate, channels, and frame count, processes samples in place without a modulation table, and obeys the audio budgets. The exact four-sample 8 Hz case `tremolo 2 100` maps `[.25, .25, .25, .25]` to `[.25, .125, 0, .125]`; broader spectral parity remains unverified.

`contrast [ENHANCEMENT]` applies nonlinear contrast enhancement from 0 to 100 (default 75), preserving the sample rate and frame count. Enhancement 0 still reshapes the waveform. The four-sample 8000 Hz case with zero enhancement is verified against SoX 14.4.2; broader nonlinear and spectral parity remains unverified.

`dcshift SHIFT` adds a finite DC offset to every sample, preserving the sample rate, channels, and frame count. Samples outside the PCM range clip with a warning. The exact four-sample 8000 Hz case with shift `.125` is verified against SoX 14.4.2; optional limiter gain is unsupported.

`vol GAIN` multiplies every sample by a finite amplitude gain; negative gains invert phase. It preserves the sample rate, channels, and frame count, and clips samples outside the PCM range with a warning. The exact four-sample 8000 Hz case with gain `-.5` is verified against SoX 14.4.2. Gain type and limiter arguments are unsupported; this does not establish full effect parity.

`echo GAIN-IN GAIN-OUT DELAY DECAY [DELAY DECAY ...]` adds up to seven parallel echoes, with delays in milliseconds and a tail through the longest delay. Input gain and decays range from 0 to 1; output gain is nonnegative. Echo output uses SoX’s 24-bit truncation. The exact one-sample 1000 Hz case `echo 1 1 1 .5` produces `[.25, .125]` from `[.25]`; this does not establish full effect parity. Output samples, tap work, and WAV bytes are bounded before expansion.

`swap` exchanges adjacent channel pairs, leaves an unpaired last channel unchanged, and preserves the sample count. `delay` takes one position per channel; omitted channels stay undelayed. Use `s` for samples (`1s` is one sample), plain numbers for seconds, `+` relative to the previous channel’s position, or `-` relative to the current input’s end. All channels extend to the input length plus the largest delay, including when a delay exceeds the input length. With no positions or only zero positions, audio is unchanged.

`oops` takes no arguments and sends the left-minus-right difference to both output channels, equivalent to `remix 1,2i 1,2i` without averaging. It requires at least two input channels and preserves the sample rate and frame count. The exact two-frame stereo case at 8000 Hz is verified against the SoX 14.4.2 alias.

Remix supports channel ranges, linear (`v`), dB (`p`), and inverted dB (`i`) weights, plus `-a`, `-m`, and `-p` mixing modes. Mode flags are separate tokens consumed once in order (`-m`, then `-a`, then `-p`); later tokens are output specifications, so a second `-p` adds an unscaled mix of all input channels. Explicit remix weights are preserved in automatic (`-a`) mode; only unweighted inputs are scaled. Trim positions can be relative to the previous position, absolute (`=`), or relative to the end (`-`); positions before the start clamp to zero. Pad accepts any number of `length@position` insertions, ordered by their positions in the original input. Positions default to absolute, with `+` relative to the previous insertion and `-` relative to the end. Plain lengths retain leading/trailing padding. Silence uses a 20 ms RMS window with percentage or dB thresholds, optional retained silence (`-l`), and negative stop periods to remove internal gaps. Its input, output, and RMS window share the sample budget; window setup, scans, copies, and restart resets count toward the work budget, with cancellation checks during processing. The exact eight-frame silent 8000 Hz input with `silence 1 .001 1%` produces zero frames; this does not establish full threshold or hysteresis parity. Compand supports per-channel attack/decay pairs, soft knees, initial volume, and look-ahead delay. Its transfer-curve setup, audio buffers, and drain work share the sample and work budgets, with cancellation checks during processing. The exact four-sample 8000 Hz identity transfer with `compand 0,0 -60,-60,0,0 -6.020599913279624` halves the amplitude; this does not establish full effect parity. Reverb accepts wet-only output and reverberance, damping, room scale, stereo depth, pre-delay, and wet gain. It retains the input frame count without appending a tail. Input, output and filter state share the sample budget; setup and per-channel filter work are charged before allocation, with cancellation checks during processing. The exact one-frame 8000 Hz fixture `reverb -w 50 50 100 0 1` produces a zero wet sample because of its 1 ms predelay. Decay, damping and stereo impulse-response parity remain unverified.

`stat` reports sample count, duration, amplitude and delta statistics, rough frequency, and volume adjustment; `-s`, `-rms`, and `-v` select scaling or volume-only output. `stats` reports overall and per-channel DC offset, extrema, peak and RMS levels, crest/flat factors, peak counts, and effective bit depth. It accepts `-b`/`-x` integer scales, `-s` scaling, and `-w` RMS window duration. Reports go to stderr and leave audio unchanged. Report bytes share the output limit with audio and other generated files; an exceeded limit rejects the operation before any report or output is published. `stat -freq` prints an unwindowed power spectrum before the summary: 2048 bins per 4096 interleaved samples, with zero-padding for the last partial block. For 8000 Hz audio the first frequency labels are `0.000000` and `1.953125`. FFT scratch storage is fixed-size; transform work and report chunks share the CPU, memory, and output budgets. Raw sample (`stat -d`) dumps are unsupported.

`synth` supports sine, square, triangle, sawtooth, trapezium, exponential, white (`noise`/`whitenoise`), triangular (`tpdfnoise`), pink, and brown noise. Tone frequencies accept Hz, `k`, note names such as `A4`, or semitone offsets such as `%0`. Sweeps use `:` (linear), `+` (quadratic), `/` (exponential), or `-` (exponential by cycle). Repeated waveform specifications select successive channels and cycle across existing channels. Each accepts `create`, `mix`, `amod`, or `fmod`, followed by frequency and optional offset, phase, and shape percentages. Null input requires a duration; finite input supplies the default duration and bounds the generated length. Null-input WAV synthesis defaults to signed 32-bit PCM; input or output `-b` overrides the precision, with output options taking precedence. Noise is randomized, and frequencies remain bounded by Nyquist. Plucked-string synthesis and just-intonation keys are unsupported.

`phaser [GAIN-IN [GAIN-OUT [DELAY [DECAY [SPEED]]]]] [-s|-t]` adds sine or triangle modulated feedback independently to each channel, preserving the sample rate and frame count without a tail. Defaults are `.4 .74 3 .4 .5`; delay is in milliseconds and speed in Hz. Delays must span at least one sample. Delay storage and the shared modulation table are bounded before allocation. The exact four-sample 8000 Hz case `phaser .5 .5 2 0 1` is verified; broader spectral parity remains unverified.

`flanger [DELAY DEPTH REGEN WIDTH SPEED SHAPE PHASE INTERP]` mixes a swept delay with the original audio without adding a tail. Defaults are `0 2 0 71 .5 sine 25 linear`; delay/depth use milliseconds, regeneration/width/phase use percentages, and speed uses Hz. It supports up to four channels, sine or triangle sweeps, and linear or quadratic interpolation. Delay state and processing work are bounded before allocation. The exact one-frame 8000 Hz case `flanger 1 0 0 100 1` maps `.25` to `.125`; short feedback and interpolation cases are also verified. Broader spectral parity remains unverified.

`vad` currently supports default settings for digital silence and recordings shorter than the first 100 ms measurement (rounded to whole frames). These inputs produce an empty recording at the original rate and channel count, without a tail. Longer nonzero recordings and custom VAD settings are rejected; voice/noise detection, search, pre-trigger and filter settings remain unsupported. The exact eight-sample silent 16 kHz case is verified against SoX 14.4.2’s startup/drain behavior. This bounded path requires no spectral or search buffers.

`loudness 0 [REFERENCE [FILTER_SIZE]]` preserves samples, rate, channels, and frame count. Reference defaults to 65 (range 50–75); filter size defaults to 1023 (range 127–2047). Zero gain skips filter setup, as in SoX 14.4.2. Nonzero gain, including the default gain of −10, is unsupported.

`splice` with no arguments preserves samples, sample rate, channels, and frame count. Splice positions and crossfade options are unsupported.

Effects share a cumulative work budget (128 Mi sample operations by default). Output expansion, filter storage, and delays are checked before allocation. Input copies, decoded audio, effect buffers, metadata, and encoding also reserve the caller’s shared live-memory budget before allocation. Codec scratch uses conservative bounds; reservations are released when storage retires, including errors and cancellation. Invalid arguments or exceeded limits leave existing output files intact.

`sox list.m3u out.wav` concatenates playlist entries in order. Relative filenames resolve from the playlist directory; comments and blank lines are ignored. Nested lists stay in the virtual filesystem, with cycles and URLs rejected. Each list is limited to 64 KiB and nesting to 64 levels; lists and referenced audio share the file, input-byte, and work limits.

Inspection reports each successful file immediately and counts failed file operands in its exit status. Local M3U and PLS playlists expand relative paths and nested playlists inside the virtual filesystem. Playlist reads and entries share the input byte and file limits; output limits apply across all reports. As in SoX, a failed audio entry stops its playlist, while later command-line operands still run.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.

`echos GAIN-IN GAIN-OUT DELAY DECAY [DELAY DECAY ...]` adds up to seven delays in milliseconds and appends their combined drain length. Input gain and decay are between zero and one; output gain is nonnegative. Processing uses independent channel state and SoX’s 24-bit output quantization. The exact 1000 Hz one-frame fixture with `echos 1 1 1 .5` produces `[0.25, 0.125]`; this establishes the single-delay fixture, not full effect parity. Delay state, tap work, and output share the audio budgets.

`overdrive [gain [colour]]` adds cubic distortion with per-channel DC rejection. Both parameters range from 0 to 100 and default to 20; gain is in dB. Zero gain leaves samples unchanged. It preserves the sample rate and frame count, uses fixed filter state, and obeys the sample, work, and output-byte limits. The exact one-frame 8000 Hz case `overdrive 20 0` maps `.25` to `.625`; broader nonlinear and spectral parity remain unverified.

`mcompand "ATTACK,DECAY TRANSFER [GAIN [INITIAL-VOLUME [0]]]"` supports a single band without crossover or lookahead, using the compand transfer curve. The exact four-sample 8000 Hz case `mcompand "0,0 -60,-60,0,0 -6.020599913279624"` halves the amplitude. Parsing, transfer state, processing work, and output bytes are bounded before allocation or writes. Multiple bands and nonzero delay are rejected; broader nonlinear and spectral parity remain unverified.

`speed FACTOR[c]` changes playback speed and pitch by relabeling the sample rate; a `c` suffix specifies cents. `sox in.wav -r 16000 -b 32 out.wav trim 0 4s speed 2` preserves the four PCM samples of an 8000 Hz input at 16000 Hz, halving its duration. Other output rates use the existing bounded resampler; output defaults to the input rate. Factors must be finite and positive, with the resulting rate between 1 and 4294967295 Hz. Exact matching-rate cases are verified; broader resampling parity remains unverified.

`chorus GAIN-IN GAIN-OUT DELAY DECAY SPEED DEPTH -s|-t [...]` mixes up to seven modulated voices and drains the longest delay. Delay (20–100) and depth (0–10) use milliseconds; speed (0.1–5) uses Hz. Input gain and decay range from zero to one, and output gain is nonnegative. Sine (`-s`) and triangle (`-t`) use SoX's quantized modulation with independent channel history and 24-bit output quantization. Delay state, live audio, voice processing, and drain work share the audio budgets; modulation is evaluated without allocating a full period table. At 1000 Hz, the one-frame input `[.25]` with `chorus .5 .5 20 0 1 0 -s` produces `[.0625]` followed by 20 zeros. This exact fixture does not establish full chorus parity.

`sox in.wav -b 8 -N out.wav` reverses the two nibbles of each PCM WAV output byte (`0x12` becomes `0x21`) without changing headers, metadata, or padding. The option applies to the next file; input reversal and non-PCM-WAV output are unsupported. Conversion shares the existing sample, work, output-byte, and cancellation limits.
