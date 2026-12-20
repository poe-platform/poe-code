import { AudioMemory } from "./memory.js";
import type { PcmAudio } from "@poe-code/audio-ast";
import { numeric, seconds } from "./parameters.js";

function position(text: string, rate: number, previous: number, length: number): number {
  const prefix = text[0];
  const samples = Math.round(
    seconds("=+-".includes(prefix ?? "") ? text.slice(1) : text, rate) * rate
  );
  if (!Number.isSafeInteger(samples) || samples < 0) throw new Error("Invalid audio position");
  const result =
    prefix === "-" ? Math.max(0, length - samples) : prefix === "+" ? previous + samples : samples;
  if (!Number.isSafeInteger(result)) throw new Error("Invalid audio position");
  return result;
}

export function padAudio(
  pcm: PcmAudio,
  args: readonly string[],
  check: (frames: number) => void,
  charge: (work: number) => void,
  memory = new AudioMemory()
): PcmAudio {
  const length = pcm.channels[0]!.length;
  let previous = -1,
    lastExplicit = 0,
    size = length;
  const pads = args.map((text, index) => {
    const parts = text.split("@");
    if (parts.length > 2) throw new Error("Invalid pad position");
    const samples = Math.round(seconds(parts[0], pcm.sampleRate) * pcm.sampleRate);
    if (!Number.isSafeInteger(samples) || samples < 0) throw new Error("Invalid pad length");
    const start =
      parts.length === 1
        ? index === 0
          ? 0
          : Infinity
        : position(parts[1]!, pcm.sampleRate, lastExplicit, length);
    if (start <= previous) throw new Error("Pad positions must be increasing");
    if (Number.isFinite(start) && start > length)
      throw new Error("Pad position after end of audio");
    previous = start;
    if (parts.length > 1) lastExplicit = start;
    size += samples;
    return { start: Math.min(start, length), samples };
  });
  check(size);
  charge(size * pcm.channels.length);
  return {
    ...pcm,
    channels: pcm.channels.map((channel) => {
      const output = memory.allocate(size * 8, () => new Float64Array(size));
      let source = 0,
        target = 0;
      for (const { start, samples } of pads) {
        output.set(channel.subarray(source, start), target);
        target += start - source + samples;
        source = start;
      }
      output.set(channel.subarray(source), target);
      return output;
    })
  };
}

export function trimAudio(
  pcm: PcmAudio,
  args: readonly string[],
  memory = new AudioMemory()
): { pcm: PcmAudio; consumed: number; unreached: number } {
  if (!args.length) throw new Error("Missing trim position");
  const length = pcm.channels[0]!.length;
  let previous = 0;
  let unreached = 0;
  const positions = args.map((text) => {
    const at = position(
      "=+-".includes(text[0] ?? "") ? text : "+" + text,
      pcm.sampleRate,
      previous,
      length
    );
    if (at < previous) throw new Error("Trim positions must be increasing");
    previous = at;
    if (at > length) unreached++;
    return Math.min(at, length);
  });
  if (positions.length % 2) positions.push(length);
  const size = positions.reduce(
    (sum, value, i) => sum + (i % 2 ? value - positions[i - 1]! : 0),
    0
  );
  return {
    consumed: positions.at(-1)!,
    unreached,
    pcm: {
      ...pcm,
      channels: pcm.channels.map((channel) => {
        const output = memory.allocate(size * 8, () => new Float64Array(size));
        let offset = 0;
        for (let i = 0; i < positions.length; i += 2) {
          output.set(channel.subarray(positions[i], positions[i + 1]), offset);
          offset += positions[i + 1]! - positions[i]!;
        }
        return output;
      })
    }
  };
}

export function remixMatrix(
  channels: number,
  args: readonly string[],
  admit: (outputs: number) => void
): number[][] {
  let index = 0,
    mode = "auto",
    power = false;
  while (
    args[index]?.startsWith("-") &&
    args[index]!.length > 1 &&
    [...args[index]!.slice(1)].every((flag) => "map".includes(flag))
  ) {
    for (const flag of args[index++]!.slice(1)) {
      if (flag === "m") mode = "manual";
      else if (flag === "a") mode = "always";
      else if (flag === "p") power = true;
      else throw new Error("Invalid remix option");
    }
  }
  if (args.length - index < 1 || args.length - index > 64)
    throw new Error("Invalid remix output channels");
  admit(args.length - index);
  const matrix = args.slice(index).map((spec) => {
    const entries: { channel: number; weight: number; explicit: boolean }[] = [];
    let weighted = false;
    if (spec === "0") return new Array<number>(channels).fill(0);
    const items = spec.split(",");
    if (spec.endsWith(",")) items.pop();
    for (const item of items) {
      const separator = [...item].findIndex((char) => "vpi".includes(char));
      const selection = separator < 0 ? item : item.slice(0, separator);
      const unit = separator < 0 ? "" : item[separator]!;
      const value =
        separator < 0
          ? 1
          : numeric(item.slice(separator + 1) || (unit === "v" ? "1" : "0"), "remix weight");
      const weight =
        unit === "p" ? 10 ** (value / 20) : unit === "i" ? -(10 ** (value / 20)) : value;
      if (!Number.isFinite(weight)) throw new Error("Invalid remix weight");
      weighted ||= separator >= 0;
      const range = selection.split("-");
      if (range.length > 2) throw new Error("Invalid remix range");
      let first = range[0] === "" ? 1 : numeric(range[0], "channel");
      let last =
        range.length === 1 ? first : range[1] === "" ? channels : numeric(range[1], "channel");
      if (![first, last].every((n) => Number.isInteger(n) && n >= 1 && n <= channels))
        throw new Error("Invalid remix channel");
      if (first > last) [first, last] = [last, first];
      for (let channel = first; channel <= last; channel++)
        entries.push({ channel: channel - 1, weight, explicit: separator >= 0 });
    }
    const divisor =
      mode === "manual" || (mode === "auto" && weighted)
        ? 1
        : power
          ? Math.sqrt(entries.length)
          : entries.length;
    const row = new Array<number>(channels).fill(0);
    for (const { channel, weight, explicit } of entries)
      row[channel] = row[channel]! + (explicit ? weight : weight / divisor);
    return row;
  });
  return matrix;
}
