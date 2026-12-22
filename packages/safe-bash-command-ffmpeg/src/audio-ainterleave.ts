import type { MediaBudgetTracker, MediaSample, MediaTrack } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export function parseAinterleaveOptions(filter: string): { count: number; shortest: boolean } {
  let count = 2;
  let shortest = false;
  const argument = filter.includes("=") ? filter.slice(filter.indexOf("=") + 1) : "";
  const options = argument ? argument.split(":") : [];
  if (options.at(-1) === "") options.pop();
  for (const [index, option] of options.entries()) {
    const separator = option.indexOf("=");
    const key = separator < 0 ? ["nb_inputs", "duration"][index] : option.slice(0, separator);
    const value = separator < 0 ? option : option.slice(separator + 1);
    if (key === "nb_inputs" || key === "n") {
      const numeric = parseFilterExpression(value, "ainterleave", { min: 1, max: 2147483647, default: 2 });
      if (numeric < 1 || numeric > 2147483647) throw new RangeError("ainterleave: inputs out of range");
      const lower = Math.floor(numeric);
      count = numeric - lower === 0.5 ? lower + lower % 2 : Math.round(numeric);
    } else if (key === "duration") {
      if (!["longest", "0", "shortest", "1"].includes(value)) throw new Error("ainterleave: unsupported duration");
      shortest = value === "shortest" || value === "1";
    } else throw new Error(`ainterleave: unsupported option ${key}`);
  }
  return { count, shortest };
}

export async function interleaveAudio(
  tracks: MediaTrack[], budget: MediaBudgetTracker, signal?: AbortSignal, shortest = false
): Promise<MediaTrack> {
  signal?.throwIfAborted();
  budget.checkCpu();
  const first = tracks[0];
  const audio = first?.decodedAudio;
  if (!first || !audio) throw new Error("ainterleave requires decoded PCM audio");
  let length = 0;
  for (const track of tracks) {
    budget.checkCpu();
    const input = track.decodedAudio;
    if (!input || input.sampleRate !== audio.sampleRate || input.channels !== audio.channels ||
      (input.channelMask ?? 0) !== (audio.channelMask ?? 0)) {
      throw new Error("ainterleave requires matching sample rates and channel layouts");
    }
    length += input.channelData[0]!.length;
    budget.checkSamples(length);
    budget.checkDuration(length / audio.sampleRate);
  }
  // Reserve retained PCM and per-input packet cursors before allocating either.
  const cursorBytes = tracks.length * 32;
  budget.allocateMemory(length * audio.channels * 8 + audio.channels * 64 + cursorBytes);
  const channelData = audio.channelData.map(() => new Float64Array(length));
  const cursors = tracks.map(() => ({ packet: 0, offset: 0 }));
  const samples: MediaSample[] = [];
  let written = 0;
  try {
    packets: while (written < length) {
      await yieldTurn(signal);
      signal?.throwIfAborted();
      budget.checkCpu();
      let selected = -1;
      let earliest = Infinity;
      for (const [index, track] of tracks.entries()) {
        budget.checkCpu();
        const cursor = cursors[index]!;
        if (cursor.offset >= track.decodedAudio!.channelData[0]!.length) {
          if (shortest) break packets;
          continue;
        }
        const packet = track.samples[cursor.packet];
        const pts = packet ? Math.round(packet.pts * 1000000 / track.timescale)
          : Math.round(cursor.offset * 1000000 / audio.sampleRate);
        if (!Number.isFinite(pts)) throw new Error("ainterleave requires finite input timestamps");
        // Strict comparison keeps equal timestamps in input order.
        if (pts < earliest) { earliest = pts; selected = index; }
      }
      if (selected < 0) break;
      const track = tracks[selected]!;
      const cursor = cursors[selected]!;
      const packet = track.samples[cursor.packet++];
      const remaining = track.decodedAudio!.channelData[0]!.length - cursor.offset;
      const count = Math.min(remaining, packet ? Math.max(0,
        Math.round(packet.duration * audio.sampleRate / track.timescale)
        - (packet.skipSamples ?? 0) - (packet.discardPadding ?? 0)) : 1024);
      if (count === 0) continue;
      budget.allocateMemory(128);
      samples.push({ ...packet, data: new Uint8Array(0), size: 0, pts: earliest, dts: earliest, cts: 0,
        duration: count * 1000000 / audio.sampleRate, isKeyframe: true, sampleDescriptionIndex: 1,
        skipSamples: 0, discardPadding: 0 });
      for (let channel = 0; channel < audio.channels; channel++) {
        for (let start = 0; start < count; start += 4096) {
          await yieldTurn(signal);
          budget.checkCpu();
          signal?.throwIfAborted();
          channelData[channel]!.set(track.decodedAudio!.channelData[channel]!.subarray(
            cursor.offset + start, cursor.offset + Math.min(count, start + 4096)), written + start);
        }
      }
      cursor.offset += count;
      written += count;
    }
    return { ...first, timescale: 1000000, duration: written * 1000000 / audio.sampleRate,
      samples, editList: undefined, decodedAudio: { ...audio,
        channelData: channelData.map(channel => channel.subarray(0, written)) } };
  } finally {
    budget.releaseMemory(cursorBytes);
  }
}
