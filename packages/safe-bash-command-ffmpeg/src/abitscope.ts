import type { MediaAudioData, MediaBudgetTracker, MediaTrack, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";
import { parseImageSize } from "./image-size.js";
import { parseColorRgba } from "./ffmpeg-colors.js";

export async function renderAbitscope(
  audio: MediaAudioData, sampleFormat: string, spec: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaTrack> {
  const equal = spec.indexOf("=");
  const options: Record<string, string> = {};
  let positional = 0;
  for (const part of equal < 0 ? [] : spec.slice(equal + 1).split(":")) {
    const separator = part.indexOf("=");
    let key = separator < 0 ? ["rate", "size", "colors", "mode"][positional++] : part.slice(0, separator);
    if (key === "r") key = "rate";
    if (key === "s") key = "size";
    if (key === "m") key = "mode";
    if (!key || !["rate", "size", "colors", "mode"].includes(key)) throw new Error(`abitscope: unsupported option ${key}`);
    options[key] = separator < 0 ? part : part.slice(separator + 1);
  }
  const dimensions = parseImageSize(options.size ?? "1024x256");
  if (!dimensions || !Number.isSafeInteger(dimensions[0] * dimensions[1] * 4)) throw new Error("abitscope: invalid size");
  const [width, height] = dimensions;
  const rate = parseFilterExpression(options.rate ?? "25", "abitscope", { ntsc: 30000 / 1001, pal: 25, film: 24 });
  if (!Number.isFinite(rate) || rate <= 0 || rate > 2147483647) throw new Error("abitscope: invalid rate");
  const mode = parseFilterExpression(options.mode ?? "bars", "abitscope", { bars: 0, trace: 1 });
  if (mode !== 0 && mode !== 1) throw new Error("abitscope: invalid mode");
  if (sampleFormat !== "s16" && sampleFormat !== "s16p") throw new Error("abitscope: requires signed PCM16 audio");
  const channels = audio.channelData;
  const count = channels[0]?.length ?? 0;
  const samplesPerFrame = Math.max(1, Math.round(audio.sampleRate / rate));
  const colors = (options.colors ?? "red|green|blue|yellow|orange|lime|pink|magenta|brown")
    .replaceAll(" ", "|").split("|").filter(Boolean);
  const channelWidth = Math.floor(width / channels.length);
  const bitWidth = Math.floor(channelWidth / 16);
  const bitHeight = Math.floor(height / 16);
  const bytes = width * height * 4;
  const scratchBytes = bytes + 16 * 8 + channels.length * 4;
  const frames: MediaVideoFrame[] = [];
  const track: MediaTrack = {
    id: 1, type: "video", handlerType: "vide", timescale: rate, duration: 0,
    language: "und", enabled: true, width, height, samples: [], decodedVideoFrames: frames,
    codecDescriptions: [{ formatFourCC: "raw ", codecName: "rawvideo", width, height, pixFmt: "rgba", sarWidth: 1, sarHeight: 1 }]
  };
  let retainedBytes = 0;
  let complete = false;
  signal?.throwIfAborted();
  budget.checkSamples(count);
  if (!count) return track;
  budget.recordFrame(width, height);
  try {
    budget.allocateMemory(scratchBytes);
    const canvas = new Uint8Array(bytes);
    const counters = new Float64Array(16);
    const foreground = new Uint8Array(channels.length * 4);
    for (let channel = 0; channel < channels.length; channel++) {
      foreground.set(parseColorRgba(colors[channel] ?? "white"), channel * 4);
    }
    let work = 0;
    for (let start = 0; start < count; start += samplesPerFrame) {
      signal?.throwIfAborted();
      if (start > 0) budget.recordFrame(width, height);
      const pts = Math.round(((audio.startSeconds ?? 0) + start / audio.sampleRate) * rate);
      budget.checkDuration((pts + 1) / rate);
      const end = Math.min(count, start + samplesPerFrame);
      const row = frames.length % height;
      if (mode === 0) {
        for (let offset = 0; offset < bytes; offset += 65536) {
          await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
          canvas.fill(0, offset, Math.min(bytes, offset + 65536));
        }
      }
      for (let channel = 0; channel < channels.length; channel++) {
        counters.fill(0);
        const samples = channels[channel]!;
        for (let sample = start; sample < end; sample++) {
          const value = Math.round(samples[sample]! * 32768);
          for (let bit = 0; bit < 16; bit++) counters[bit]! += (value >>> bit) & 1;
          work += 16;
          if (work >= 16384) { work = 0; await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        }
        for (let bit = 0; bit < 16; bit++) {
          if (mode === 0) {
            const length = Math.floor((channelWidth - 1) * counters[15 - bit]! / (end - start));
            if (length <= 0) continue;
            for (let y = 1; y < bitHeight - 1; y++) {
              const offset = ((bit * bitHeight + y) * width + channel * channelWidth) * 4;
              for (let x = 0; x < length; x++) {
                for (let component = 0; component < 4; component++) {
                  canvas[offset + x * 4 + component] = foreground[channel * 4 + component]!;
                }
                if (++work >= 16384) { work = 0; await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
              }
            }
          } else {
            const intensity = Math.floor(counters[15 - bit]! * 255 / (end - start));
            const offset = (row * width + channel * channelWidth + bit * bitWidth) * 4;
            for (let x = 0; x < bitWidth; x++) {
              for (let component = 0; component < 4; component++) {
                canvas[offset + x * 4 + component] = Math.floor((intensity * foreground[channel * 4 + component]! + 127) / 255);
              }
              if (++work >= 16384) { work = 0; await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            }
          }
        }
      }
      retainedBytes += bytes + 128;
      budget.allocateMemory(bytes + 128);
      const data = new Uint8Array(bytes);
      for (let offset = 0; offset < bytes; offset += 65536) {
        await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        data.set(canvas.subarray(offset, offset + 65536), offset);
      }
      frames.push({ width, height, data, ptsSeconds: pts / rate, durationSeconds: 1 / rate, keyframe: true });
    }
    complete = true;
  } finally {
    budget.releaseMemory(scratchBytes + (complete ? 0 : retainedBytes));
  }
  return { ...track, duration: Math.round(frames.at(-1)!.ptsSeconds * rate) + 1 };
}
