import type { FormatOptions } from "./process.js";

export function numeric(text: string | undefined, label: string): number {
  if (text === undefined || text.trim() === "") throw new Error(`Missing ${label}`);
  const value = Number(text);
  if (!Number.isFinite(value)) throw new Error(`Invalid ${label}: ${text}`);
  return value;
}

export function seconds(text: string | undefined, rate: number): number {
  if (text?.endsWith("s")) return numeric(text.slice(0, -1), "sample position") / rate;
  if (text?.includes(":"))
    return text.split(":").reduce((sum, part) => sum * 60 + numeric(part, "time"), 0);
  return numeric(text, "time");
}

export function frequency(text: string | undefined): number {
  return text?.endsWith("k")
    ? 1000 * numeric(text.slice(0, -1), "frequency")
    : numeric(text, "frequency");
}

// Supported SoX effect syntax; the parser and named help share this registry.
export const effects = new Map([
  ["allpass", "allpass frequency width[h|k|q|o]"],
  ["band", "band [-n] center [width[h|k|q|o]]"],
  ["bandpass", "bandpass [-c] frequency width[h|k|q|o]"],
  ["bandreject", "bandreject frequency width[h|k|q|o]"],
  ["bass", "bass gain [frequency(100) [width[s|h|k|q|o]](0.5s)]"],
  ["bend", "bend {start,cents,end}"],
  ["biquad", "biquad b0 b1 b2 a0 a1 a2"],
  ["chorus", "chorus gain-in gain-out delay decay speed depth -s|-t [delay decay speed depth -s|-t ...]"],
  ["channels", "channels number"],
  ["compand", "compand attack1,decay1{,attack2,decay2} [soft-knee-dB:]in-dB1[,out-dB1]{,in-dB2,out-dB2} [gain [initial-volume-dB [delay]]]"],
  ["contrast", "contrast [enhancement (75)]"],
  ["dcshift", "dcshift shift [ limitergain ]"],
  ["deemph", "deemph"],
  ["delay", "delay {position}"],
  ["dither", "dither"],
  ["downsample", "downsample [factor (2)]"],
  ["earwax", "earwax"],
  ["echo", "echo gain-in gain-out delay decay [ delay decay ... ]"],
  ["echos", "echos gain-in gain-out delay decay [ delay decay ... ]"],
  ["equalizer", "equalizer frequency width[q|o|h|k] gain"],
  ["fade", "fade [ type ] fade-in-length [ stop-position [ fade-out-length ] ]"],
  ["fir", "fir coef-file|coef1 coef2 [coefs ...] (no stdin)"],
  ["flanger", "flanger [delay depth regen width speed shape phase interp]"],
  ["gain", "gain [-n|-l] [gain-dB]"],
  ["highpass", "highpass [-1|-2] frequency [width[q|o|h|k](0.707q)]"],
  ["hilbert", "hilbert [-n taps]"],
  ["loudness", "loudness [gain [ref]]"],
  ["lowpass", "lowpass [-1|-2] frequency [width[q|o|h|k]](0.707q)"],
  ["mcompand", "mcompand quoted_compand_args [crossover_frequency[k] quoted_compand_args [...]] (lookahead delay must be 0)"],
  ["noiseprof", "noiseprof [profile-file]"],
  ["noisered", "noisered [profile-file [amount]]"],
  ["norm", "norm [level]"],
  ["oops", "oops"],
  ["overdrive", "overdrive [gain [colour]]"],
  ["pad", "pad {length[@position]}"],
  ["phaser", "phaser gain-in gain-out delay decay speed [ -s | -t ]"],
  ["pitch", "pitch [-q] shift-in-cents [segment-ms [search-ms [overlap-ms]]]"],
  ["rate", "rate [-q|-l|-m|-h|-v] [-M|-I|-L|-p phase] [-s|-b bandwidth] [-a] [RATE[k]]"],
  ["remix", "remix [-m|-a] [-p] <0|in-chan[v|p|i volume]{,in-chan[v|p|i volume]}>"],
  ["repeat", "repeat [count (1)]"],
  ["reverb", "reverb [-w|--wet-only] [reverberance (50%) [HF-damping (50%) [room-scale (100%) [stereo-depth (100%) [pre-delay (0ms) [wet-gain (0dB)]]]]]]"],
  ["reverse", "reverse"],
  ["riaa", "riaa"],
  ["silence", "silence [ -l ] above_periods [ duration threshold[d|%] ] [ below_periods duration threshold[d|%] ]"],
  ["sinc", "sinc frequency|-frequency"],
  ["spectrogram", "spectrogram -r [-A] [-l] [-s] [-Z max-dBFS] [-x width] [-y height] [-S start] [-o PNG] (mono only)"],
  ["speed", "speed factor[c]"],
  ["splice", "splice [position]"],
  ["stat", "stat [-s N] [-rms] [-freq] [-v]"],
  ["stats", "stats [-b bits|-x bits|-s scale] [-w window-time]"],
  ["stretch", "stretch [1] (factor 1 only)"],
  ["swap", "swap"],
  ["synth", "synth [-n] [length] type [combine] [frequency [offset [phase [p1 [p2 [p3]]]]]] ... (no pluck)"],
  ["tempo", "tempo [-q] [-m | -s | -l] factor [segment-ms [search-ms [overlap-ms]]]"],
  ["treble", "treble gain [frequency(3000) [width[s|h|k|q|o]](0.5s)]"],
  ["tremolo", "tremolo speed_Hz [depth_percent]"],
  ["trim", "trim {position}"],
  ["upsample", "upsample [factor (2)]"],
  ["vad", "vad"],
  ["vol", "vol GAIN [TYPE [LIMITERGAIN]]"]
]);

const signedRawBits = new Map([
  ["s1", 8], ["s8", 8], ["sb", 8],
  ["s2", 16], ["s16", 16], ["sw", 16],
  ["s3", 24], ["s24", 24],
  ["s4", 32], ["s32", 32], ["sl", 32]
]);

const unsignedRawBits = new Map([
  ["fssd", 8], ["sou", 8], ["u1", 8], ["u8", 8], ["ub", 8],
  ["u2", 16], ["u16", 16], ["uw", 16],
  ["u3", 24], ["u24", 24],
  ["u4", 32], ["u32", 32]
]);

const floatingRawBits = new Map([
  ["f4", 32], ["f32", 32],
  ["f8", 64], ["f64", 64]
]);

export const formatNames = [
  "wav",
  "raw",
  "aiff",
  "aif",
  "aifc",
  "au",
  "snd",
  "flac",
  "mp3",
  "ogg",
  "vorbis",
  ...signedRawBits.keys(),
  ...unsignedRawBits.keys(),
  ...floatingRawBits.keys()
];

export function resolveFileFormat(options: FormatOptions, name: string): void {
  const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  if (!options.type && formatNames.includes(extension)) options.type = extension;
  const type = options.type ?? "";
  const bits = signedRawBits.get(type) ?? unsignedRawBits.get(type) ?? floatingRawBits.get(type);
  if (bits !== undefined)
    Object.assign(options, {
      type: "raw",
      encoding: unsignedRawBits.has(type) ? "unsigned-integer"
        : floatingRawBits.has(type) ? "floating-point" : "signed-integer",
      bits
    });
}
