import type { MediaBudgetTracker, MediaTrack, createMediaAstRegistry } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { seekAmovieWav } from "./amovie-seek.js";

export async function openAmovie(
  argument: string,
  registry: ReturnType<typeof createMediaAstRegistry>,
  read: (path: string) => Promise<Uint8Array>,
  budget: MediaBudgetTracker,
  signal?: AbortSignal
): Promise<MediaTrack> {
  const options: string[] = [];
  let option = "";
  let quoted = false;
  for (let i = 0; i < argument.length; i++) {
    const char = argument[i]!;
    if (char === "'") quoted = !quoted;
    else if (!quoted && char === "\\" && i + 1 < argument.length) option += argument[++i]!;
    else if (!quoted && char === ":") { options.push(option); option = ""; }
    else option += char;
  }
  if (quoted) throw new Error("amovie: unterminated option quote");
  options.push(option);
  let filename = "";
  let format: string | undefined;
  let sampleRate: number | undefined;
  let loop = 1;
  let discontinuity = 0;
  let seek = 0;
  let streamIndex: number | undefined;
  for (const [index, item] of options.entries()) {
    const equals = item.indexOf("=");
    const key = equals < 0 ? ["filename", "format_name"][index] : item.slice(0, equals);
    const value = equals < 0 ? item : item.slice(equals + 1);
    if (key === "filename") filename = value;
    else if (key === "seek_point" || key === "sp") {
      seek = Number(value);
      if (!value.trim() || !Number.isFinite(seek) || seek < 0) throw new Error("amovie: invalid seek_point");
    }
    else if (key === "dec_threads") {
      const threads = Number(value);
      if (!value.trim() || !Number.isInteger(threads) || threads < 0 || threads > 2147483647) {
        throw new Error("amovie: invalid dec_threads");
      }
    }
    else if (key === "format_name" || key === "f") format = value || undefined;
    else if (key === "streams" || key === "s") {
      if (!value || !Array.from(value).every(char => char >= "0" && char <= "9") ||
          !Number.isSafeInteger(Number(value))) {
        throw new Error("amovie: expected one stream index");
      }
      streamIndex = Number(value);
    }
    else if (key === "discontinuity") {
      const duration = value.trim();
      const divisor = duration.endsWith("ms") ? 1000 : duration.endsWith("us") ? 1_000_000 : 1;
      const number = divisor !== 1 ? duration.slice(0, -2) : duration.endsWith("s") ? duration.slice(0, -1) : duration;
      discontinuity = Number(number) / divisor;
      if (!number.trim() || !Number.isFinite(discontinuity) || discontinuity < 0) {
        throw new Error("amovie: invalid discontinuity");
      }
    }
    else if (key === "loop") {
      loop = Number(value);
      if (!value.trim() || !Number.isInteger(loop) || loop < 1 || loop > 2147483647) {
        throw new Error("amovie: loop requires a finite positive integer");
      }
    } else if (key === "format_opts") {
      const separator = value.indexOf("=");
      if (value.slice(0, separator) !== "sample_rate") throw new Error("amovie: unsupported format option");
      sampleRate = Number(value.slice(separator + 1));
      if (!Number.isSafeInteger(sampleRate) || sampleRate < 1 || sampleRate > 2147483647) {
        throw new Error("amovie: invalid sample_rate");
      }
    } else throw new Error(`amovie: unsupported option ${key}`);
  }
  if (!filename || filename.includes(":") || filename === "-") throw new Error("amovie: expected a local virtual filename");
  signal?.throwIfAborted();
  budget.checkCpu();
  const bytes = await read(filename);
  const plugin = format ? registry.findByFormatName(format) : registry.detect(bytes, filename);
  if (!plugin?.canDemux) throw new Error("amovie: unsupported input format");
  if (seek > 0 && plugin.id !== "wav") throw new Error("amovie: seeking requires PCM WAV audio");
  const document = plugin.parse(bytes, { filename, sampleRate, decodeAudio: seek === 0, budget });
  let track = streamIndex === undefined ? document.tracks.find(track => track.type === "audio")
    : document.tracks[streamIndex];
  if (!track || track.type !== "audio") throw new Error("amovie: no audio stream");
  budget.checkStreams(document.tracks.length);
  budget.checkDuration(document.durationSeconds);
  budget.checkSamples(track.samples.length);
  if (seek > 0) track = await seekAmovieWav(track, seek, registry, budget, signal);
  else for (const packet of track.samples) {
    await yieldTurn(signal);
    signal?.throwIfAborted();
    budget.recordFrame(0, 0);
    budget.allocateMemory(96);
    if (packet.duration < 0) throw new Error("amovie: invalid packet duration");
  }
  if (loop === 1) return correctDiscontinuities(track, discontinuity, budget, signal);
  const audio = track.decodedAudio;
  if (!audio) throw new Error("amovie: looping requires decoded audio");
  const length = audio.channelData[0]?.length ?? 0;
  if (length === 0) return track;
  budget.checkDuration(length * loop / audio.sampleRate);
  budget.checkSamples(track.samples.length * loop);
  budget.allocateMemory(audio.channelData.reduce((bytes, channel) => bytes + channel.byteLength, 0) * loop);
  const channelData = audio.channelData.map(channel => channel instanceof Float64Array
    ? new Float64Array(length * loop) : new Float32Array(length * loop));
  const samples: MediaTrack["samples"][number][] = [];
  for (let copy = 0; copy < loop; copy++) {
    await yieldTurn(signal);
    signal?.throwIfAborted();
    budget.checkCpu();
    for (let channel = 0; channel < channelData.length; channel++) {
      channelData[channel]!.set(audio.channelData[channel]!, copy * length);
    }
    for (const packet of track.samples) {
      signal?.throwIfAborted();
      if (copy > 0) {
        budget.recordFrame(0, 0);
        budget.allocateMemory(96);
      }
      // Movie sources restart their original timestamps on each pass.
      samples.push(packet);
    }
  }
  return correctDiscontinuities({ ...track, duration: track.duration * loop, samples,
    decodedAudio: { ...audio, channelData } }, discontinuity, budget, signal);
}

async function correctDiscontinuities(track: MediaTrack, threshold: number, budget: MediaBudgetTracker, signal?: AbortSignal): Promise<MediaTrack> {
  if (!threshold) return track;
  budget.allocateMemory(track.samples.length * 96);
  let offset = 0;
  let previous: number | undefined;
  const samples: MediaTrack["samples"][number][] = [];
  for (const packet of track.samples) {
    await yieldTurn(signal);
    signal?.throwIfAborted();
    budget.checkCpu();
    let pts = packet.pts + offset;
    // Movie compares successive PTS, not packet ends, and retains its
    // correction across seeks back to the start of the source.
    const delta = previous === undefined ? 0 : pts - previous;
    if (delta < 0 || delta > threshold * track.timescale) {
      offset -= delta;
      pts -= delta;
    }
    previous = pts;
    samples.push({ ...packet, pts, dts: packet.dts + offset });
  }
  return { ...track, samples };
}
