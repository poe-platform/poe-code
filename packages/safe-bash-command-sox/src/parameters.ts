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

export const effects = new Set([
  "spectrogram",
  "noisered",
  "chorus",
  "sinc",
  "noiseprof",
  "dither",
  "loudness",
  "fir",
  "hilbert",
  "overdrive",
  "flanger",
  "echos",
  "phaser",
  "echo",
  "vol",
  "dcshift",
  "contrast",
  "tremolo",
  "earwax",
  "deemph",
  "riaa",
  "treble",
  "bass",
  "biquad",
  "band",
  "bandpass",
  "bandreject",
  "allpass",
  "equalizer",
  "highpass",
  "lowpass",
  "bend",
  "stretch",
  "tempo",
  "speed",
  "pitch",
  "silence",
  "vad",
  "reverb",
  "compand",
  "mcompand",
  "splice",
  "trim",
  "pad",
  "delay",
  "norm",
  "gain",
  "rate",
  "channels",
  "remix",
  "oops",
  "fade",
  "reverse",
  "repeat",
  "swap",
  "stat",
  "stats",
  "synth"
]);

const signedRawBits = new Map([
  ["s1", 8], ["s8", 8], ["sb", 8],
  ["s2", 16], ["s16", 16], ["sw", 16],
  ["s3", 24], ["s24", 24],
  ["s4", 32], ["s32", 32], ["sl", 32]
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
  ...signedRawBits.keys()
];

export function resolveFileFormat(options: FormatOptions, name: string): void {
  const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  if (!options.type && formatNames.includes(extension)) options.type = extension;
  const bits = signedRawBits.get(options.type ?? "");
  if (bits !== undefined)
    Object.assign(options, { type: "raw", encoding: "signed-integer", bits });
}
