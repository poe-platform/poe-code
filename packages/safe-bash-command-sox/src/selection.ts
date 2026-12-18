import type { PcmAudio } from "@poe-code/audio-ast";
import { numeric, seconds } from "./parameters.js";

export function trimAudio(
  pcm: PcmAudio,
  args: readonly string[]
): { pcm: PcmAudio; consumed: number; unreached: number } {
  if (!args.length) throw new Error("Missing trim position");
  const length = pcm.channels[0]!.length;
  let previous = 0;
  let unreached = 0;
  const positions = args.map((text) => {
    const relative = !text.startsWith("=") && !text.startsWith("-");
    const value = seconds(relative ? text : text.slice(1), pcm.sampleRate);
    if (value < 0) throw new Error("Invalid trim position");
    const samples = Math.round(value * pcm.sampleRate);
    const position = relative
      ? previous + samples
      : text.startsWith("-")
        ? length - samples
        : samples;
    if (!Number.isSafeInteger(position) || position < previous)
      throw new Error("Trim positions must be increasing");
    previous = position;
    if (position > length) unreached++;
    return Math.min(position, length);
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
        const output = new Float64Array(size);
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
  while (args[index]?.startsWith("-")) {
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
    const entries: { channel: number; weight: number }[] = [];
    let weighted = false;
    if (spec === "0") return new Array<number>(channels).fill(0);
    for (const item of spec.split(",")) {
      const separator = [...item].findIndex((char) => "vpi".includes(char));
      const selection = separator < 0 ? item : item.slice(0, separator);
      const unit = separator < 0 ? "" : item[separator]!;
      const value =
        separator < 0
          ? 1
          : numeric(item.slice(separator + 1) || (unit === "i" ? "1" : ""), "remix weight");
      const weight = unit === "p" ? 10 ** (value / 20) : unit === "i" ? -value : value;
      if (!Number.isFinite(weight)) throw new Error("Invalid remix weight");
      weighted ||= separator >= 0;
      const range = selection.split("-");
      if (range.length > 2) throw new Error("Invalid remix range");
      const first = range[0] === "" ? 1 : numeric(range[0], "channel");
      const last =
        range.length === 1 ? first : range[1] === "" ? channels : numeric(range[1], "channel");
      if (
        ![first, last].every((n) => Number.isInteger(n) && n >= 1 && n <= channels) ||
        first > last
      )
        throw new Error("Invalid remix channel");
      for (let channel = first; channel <= last; channel++)
        entries.push({ channel: channel - 1, weight });
    }
    const divisor =
      mode === "manual" || (mode === "auto" && weighted)
        ? 1
        : power
          ? Math.sqrt(entries.length)
          : entries.length;
    const row = new Array<number>(channels).fill(0);
    for (const { channel, weight } of entries) row[channel] = row[channel]! + weight / divisor;
    return row;
  });
  return matrix;
}
