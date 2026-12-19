import type { PcmAudio } from "@poe-code/audio-ast";
import type { AudioMemory } from "./memory.js";
import { statSpectrum } from "./stat-spectrum.js";
import { numeric } from "./parameters.js";

function fixed(value: number, digits: number): string {
  return Number.isNaN(value)
    ? "-nan"
    : value === Infinity
      ? "inf"
      : value === -Infinity
        ? "-inf"
        : value.toFixed(digits);
}

export function* statAudio(pcm: PcmAudio, args: readonly string[], unsigned: boolean, charge: (samples: number) => void, memory: AudioMemory): Generator<string> {
  let scale = 2 ** 31 - 1,
    rmsScale = false,
    volumeOnly = false,
    frequency = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "-v") volumeOnly = true;
    else if (args[i] === "-freq") frequency = true;
    else if (args[i] === "-rms") rmsScale = true;
    else if (args[i] === "-s") {
      scale = numeric(args[++i], "stat scale");
      if (scale <= 0) throw new Error("Stat scale must be positive");
    } else throw new Error(`Unsupported stat option ${args[i]}`);
  }
  if (frequency) yield* statSpectrum(pcm, charge, memory);
  const frames = pcm.channels[0]!.length;
  const count = frames * pcm.channels.length;
  let low = 0,
    high = 0,
    sum = 0,
    absolute = 0,
    squares = 0;
  let last = 0,
    maxDelta = 0,
    deltas = 0,
    deltaSquares = 0;
  const bins = [0, 0, 0, 0];
  for (let frame = 0; frame < frames; frame++) {
    if (frame % 4096 === 0) charge(0);
    for (let channel = 0; channel < pcm.channels.length; channel++) {
      const integer = Math.max(
        -(2 ** 31),
        Math.min(2 ** 31 - 1, Math.round(pcm.channels[channel]![frame]! * 2 ** 31))
      );
      const value = integer / scale;
      if (frame === 0 && channel === 0) low = high = last = value;
      low = Math.min(low, value);
      high = Math.max(high, value);
      sum += value;
      absolute += Math.abs(value);
      squares += value * value;
      const delta = Math.abs(value - last);
      maxDelta = Math.max(maxDelta, delta);
      deltas += delta;
      deltaSquares += delta * delta;
      last = value;
      bins[(integer >> 30) + 2]!++;
    }
  }
  const peak = Math.max(-low, high);
  const volume = (2 ** 31 - 1) / (peak * scale);
  if (volumeOnly && peak > 0) {
    yield `${fixed(volume, 3)}\n`;
    return;
  }
  const rms = Math.sqrt(squares / count);
  const divisor = rmsScale ? rms : 1;
  const row = (label: string, value: string) => `${label.padEnd(19)}${value.padStart(12)}\n`;
  let text =
    row("Samples read:", String(count)) +
    row("Length (seconds):", fixed(frames / pcm.sampleRate, 6));
  text += rmsScale ? row("Scaled by rms:", fixed(rms, 6)) : row("Scaled by:", fixed(scale, 1));
  for (const [label, value] of [
    ["Maximum amplitude:", high],
    ["Minimum amplitude:", low],
    ["Midline amplitude:", (low + high) / 2],
    ["Mean    norm:", absolute / count],
    ["Mean    amplitude:", sum / count],
    ["RMS     amplitude:", rms],
    ["Maximum delta:", maxDelta],
    ["Minimum delta:", 0],
    ["Mean    delta:", deltas / (count - 1)],
    ["RMS     delta:", Math.sqrt(deltaSquares / (count - 1))]
  ] as const)
    text += row(label, fixed(value / divisor, 6));
  const rough = (Math.sqrt(deltaSquares / squares) * pcm.sampleRate) / (2 * Math.PI);
  text += row(
    "Rough   frequency:",
    String(Number.isFinite(rough) ? Math.trunc(rough) : -2147483648)
  );
  if (peak > 0) text += row("Volume adjustment:", fixed(volume, 3));
  if (bins[2] === 0 && bins[3] === 0) text += "\nProbably text, not sound\n";
  else {
    const ratio = (bins[0]! + bins[3]!) / (bins[1]! + bins[2]!);
    if (ratio >= 3) text += `\nTry: -t raw -e ${unsigned ? "signed" : "unsigned"}-integer -b 8 \n`;
    else if (ratio > 1 / 3)
      text +=
        ratio >= 0.5 && ratio <= 2 ? "\nTry: -t raw -e mu-law -b 8 \n" : "\nCan't guess the type\n";
  }
  yield text;
}

function significant(value: number): string {
  if (Math.abs(value) < 1000) return String(Number(value.toPrecision(3)));
  const suffixes = ["", "k", "M", "G"];
  let unit = 0;
  while (Math.abs(value) >= 1000 && unit < suffixes.length - 1) {
    value /= 1000;
    unit++;
  }
  return `${value.toFixed(value < 10 ? 2 : value < 100 ? 1 : 0)}${suffixes[unit]}`;
}

function bitDepth(mask: number, low: number, high: number): string {
  let precision = 32;
  for (; precision && !(mask & 1); precision--) mask >>>= 1;
  let used = precision;
  mask = Math.round(high * 2 ** 31);
  if (low < 0) mask |= ~(Math.round(low * 2 ** 31) << 1);
  for (; used && !(mask & 0x80000000); used--) mask <<= 1;
  return `${String(used).padStart(2)}/${String(precision).padEnd(2)}`;
}

export function statsAudio(pcm: PcmAudio, args: readonly string[], charge?: (samples: number) => void): string {
  let scale = 1,
    bits = 0,
    hexBits = 0,
    window = 0.05;
  for (let i = 0; i < args.length; i++) {
    const token = args[i]!;
    const option = token.slice(0, 2);
    if (!["-s", "-b", "-x", "-w"].includes(option))
      throw new Error(`Unsupported stats option ${token}`);
    const value = numeric(token.length > 2 ? token.slice(2) : args[++i], `stats ${option}`);
    if (option === "-w") {
      if (value < 0.01 || value > 10) throw new Error("Stats window out of range");
      window = value;
    } else if (option === "-s") {
      if (value < -99 || value > 99) throw new Error("Stats scale out of range");
      scale = value;
    } else {
      if (!Number.isInteger(value) || value < 2 || value > 32)
        throw new Error("Stats bit depth out of range");
      if (option === "-x") hexBits = value;
      else bits = value;
    }
  }
  bits = hexBits || bits;
  const frames = pcm.channels[0]!.length;
  if (!frames) return "sox WARN stats: no audio\n";
  const settling = Math.round(5 * window * pcm.sampleRate);
  const decay = Math.exp(-1 / (window * pcm.sampleRate));
  const channels = pcm.channels.map((channel) => {
    let low = 2,
      high = -2,
      sum = 0,
      squares = 0,
      smoothed = 0,
      trough = 2,
      peak = 0,
      mask = 0;
    for (let i = 0; i < frames; i++) {
      if (i % 4096 === 0) charge?.(0);
      const integer = Math.max(
        -(2 ** 31),
        Math.min(2 ** 31 - 1, Math.round(channel[i]! * 2 ** 31))
      );
      const value = integer / 2 ** 31;
      low = Math.min(low, value);
      high = Math.max(high, value);
      sum += value;
      squares += value * value;
      smoothed = smoothed * decay + value * value * (1 - decay);
      if (i >= settling) {
        trough = Math.min(trough, smoothed);
        peak = Math.max(peak, smoothed);
      }
      mask |= integer;
    }
    // Count runs at the final extrema; an earlier extremum cannot contribute.
    let minRun = 0,
      maxRun = 0,
      runs = 0,
      count = 0;
    for (let i = 0; i <= frames; i++) {
      if (i % 4096 === 0) charge?.(0);
      const value =
        i === frames
          ? NaN
          : Math.max(-(2 ** 31), Math.min(2 ** 31 - 1, Math.round(channel[i]! * 2 ** 31))) /
            2 ** 31;
      if (value === low) {
        minRun++;
        count++;
      } else {
        runs += minRun * minRun;
        minRun = 0;
      }
      if (value === high) {
        maxRun++;
        count++;
      } else {
        runs += maxRun * maxRun;
        maxRun = 0;
      }
    }
    const rms = squares / frames;
    if (frames < settling) trough = peak = rms;
    return { low, high, dc: sum / frames, rms, trough, peak, mask, count, runs };
  });
  const overall = {
    low: Math.min(...channels.map((c) => c.low)),
    high: Math.max(...channels.map((c) => c.high)),
    dc: channels.reduce((value, c) => (Math.abs(c.dc) > Math.abs(value) ? c.dc : value), 0),
    rms: channels.reduce((sum, c) => sum + c.rms, 0) / channels.length,
    trough: Math.min(...channels.map((c) => c.trough)),
    peak: Math.max(...channels.map((c) => c.peak)),
    mask: channels.reduce((mask, c) => mask | c.mask, 0),
    count: channels.reduce((sum, c) => sum + c.count, 0),
    runs: channels.reduce((sum, c) => sum + c.runs, 0)
  };
  const columns = channels.length > 1 ? [overall, ...channels] : channels;
  const amplitude = (value: number) => {
    if (!bits) return fixed(value * scale, Math.abs(scale) < 10 ? 6 : 5);
    const integer = Math.min(2 ** (bits - 1) - 1, Math.floor(value * 2 ** (bits - 1) + 0.5));
    return hexBits ? (integer < 0 ? "-" : "") + Math.abs(integer).toString(16) : String(integer);
  };
  let text =
    channels.length === 2
      ? "             Overall     Left      Right\n"
      : channels.length > 2
        ? `             Overall${channels.map((_, i) => `     Ch${String(i + 1).padEnd(3)}`).join("")}\n`
        : "";
  const row = (label: string, values: string[]) =>
    label.padEnd(10) + values.map((v) => v.padStart(10)).join("") + "\n";
  for (const [label, key] of [
    ["DC offset", "dc"],
    ["Min level", "low"],
    ["Max level", "high"]
  ] as const)
    text += row(
      label,
      columns.map((c) => amplitude(c[key]))
    );
  text += row(
    "Pk lev dB",
    columns.map((c) => fixed(20 * Math.log10(Math.max(-c.low, c.high)), 2))
  );
  for (const [label, key] of [
    ["RMS lev dB", "rms"],
    ["RMS Pk dB", "peak"],
    ["RMS Tr dB", "trough"]
  ] as const)
    text += row(
      label,
      columns.map((c) =>
        key === "trough" && c[key] === 1 ? "-" : fixed(10 * Math.log10(c[key]), 2)
      )
    );
  text +=
    "Crest factor" +
    columns
      .map((c, i) =>
        (channels.length > 1 && i === 0
          ? "-"
          : fixed(c.rms ? Math.max(-c.low, c.high) / Math.sqrt(c.rms) : 1, 2)
        ).padStart(i === 0 ? 8 : 10)
      )
      .join("") +
    "\n";
  text +=
    "Flat factor" +
    columns
      .map((c, i) => fixed(20 * Math.log10(c.runs / c.count), 2).padStart(i === 0 ? 9 : 10))
      .join("") +
    "\n";
  text +=
    "Pk count   " +
    columns
      .map((c, i) =>
        significant(c.count / (channels.length > 1 && i === 0 ? channels.length : 1)).padStart(
          i === 0 ? 9 : 10
        )
      )
      .join("") +
    "\n";
  text +=
    "Bit-depth      " + columns.map((c) => bitDepth(c.mask, c.low, c.high)).join("     ") + "\n";
  text += `Num samples${significant(frames).padStart(9)}\nLength s   ${fixed(frames / pcm.sampleRate, 3).padStart(9)}\nScale max  ${amplitude(1).padStart(9)}\nWindow s   ${fixed(window, 3).padStart(9)}\n`;
  return text;
}
