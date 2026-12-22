import type { MediaAudioData, MediaBudgetTracker, MediaTrack, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseColorRgba } from "./ffmpeg-colors.js";
import { parseFilterExpression } from "./filter-expression.js";
import { parseImageSize } from "./image-size.js";

export async function renderShowwaves(
  audio: MediaAudioData, spec: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaTrack> {
  const equal = spec.indexOf("=");
  const options: Record<string, string> = {};
  let positional = 0;
  for (const part of equal < 0 ? [] : spec.slice(equal + 1).split(":")) {
    const separator = part.indexOf("=");
    let key = separator < 0 ? ["size", "mode", "n", "rate", "split_channels", "colors", "scale", "draw"][positional++] : part.slice(0, separator);
    if (key === "s") key = "size";
    if (key === "r") key = "rate";
    if (!key || !["size", "mode", "rate", "colors", "scale", "draw"].includes(key)) {
      throw new Error(`showwaves: unsupported option ${key}`);
    }
    options[key] = separator < 0 ? part : part.slice(separator + 1);
  }
  const dimensions = parseImageSize(options.size ?? "600x240");
  if (!dimensions || !Number.isSafeInteger(dimensions[0] * dimensions[1] * 4)) throw new Error("showwaves: invalid size");
  const [width, height] = dimensions;
  const rate = parseFilterExpression(options.rate ?? "25", "showwaves", {});
  if (!Number.isFinite(rate) || rate <= 0 || rate > audio.sampleRate) throw new Error("showwaves: invalid rate");
  const mode = parseFilterExpression(options.mode ?? "point", "showwaves", { point: 0 });
  if (mode !== 0) throw new Error("showwaves: unsupported mode");
  const scale = parseFilterExpression(options.scale ?? "lin", "showwaves", { lin: 0, log: 1, sqrt: 2, cbrt: 3 });
  if (!Number.isInteger(scale) || scale < 0 || scale > 3) throw new Error("showwaves: invalid scale");
  const draw = parseFilterExpression(options.draw ?? "scale", "showwaves", { scale: 0, full: 1 });
  if (draw !== 0 && draw !== 1) throw new Error("showwaves: invalid draw");
  const channels = audio.channelData;
  const count = channels[0]?.length ?? 0;
  const samplesPerFrame = audio.sampleRate / rate;
  const samplesPerColumn = Math.ceil(samplesPerFrame / width);
  const historySamples = Math.round(2 * samplesPerFrame * channels.length);
  const drawnSamples = Math.min(historySamples, width * samplesPerColumn);
  const colors = (options.colors ?? "red|green|blue|yellow|orange|lime|pink|magenta|brown")
    .replaceAll(" ", "|").split("|").filter(Boolean);
  const frames: MediaVideoFrame[] = [];
  const track: MediaTrack = {
    id: 1, type: "video", handlerType: "vide", timescale: rate, duration: 0,
    language: "und", enabled: true, width, height, samples: [], decodedVideoFrames: frames,
    codecDescriptions: [{ formatFourCC: "raw ", codecName: "rawvideo", width, height, pixFmt: "rgba", sarWidth: 1, sarHeight: 1 }]
  };
  signal?.throwIfAborted();
  budget.checkSamples(count);
  if (!count) return track;
  budget.recordFrame(width, height);
  const bytes = width * height * 4;
  const colorBytes = channels.length * 4;
  let retainedBytes = 0;
  let complete = false;
  try {
    budget.allocateMemory(colorBytes);
    const foreground = new Uint8Array(colorBytes);
    const intensity = draw === 1 ? 255 : Math.floor(255 * width / (channels.length * samplesPerFrame)) & 255;
    let color = parseColorRgba("white");
    for (let channel = 0; channel < channels.length; channel++) {
      if (colors[channel]) color = parseColorRgba(colors[channel]!);
      for (let c = 0; c < 4; c++) foreground[channel * 4 + c] = Math.floor(color[c]! * intensity / 255);
    }
    let work = 0;
    for (let frame = 0, start = 0; start < count; frame++) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      if (frame > 0) budget.recordFrame(width, height);
      const end = Math.min(count, Math.round((frame + 1) * samplesPerFrame));
      const pts = Math.round(((audio.startSeconds ?? 0) * audio.sampleRate + start + historySamples - drawnSamples) / samplesPerFrame);
      budget.checkDuration((pts + 1) / rate);
      retainedBytes += bytes + 128;
      budget.allocateMemory(bytes + 128);
      const data = new Uint8Array(bytes);
      const middle = Math.floor(height / 2);
      for (let i = 0; i < drawnSamples; i++) {
        for (let channel = 0; channel < channels.length; channel++) {
          // Read the native rolling history directly from retained PCM. Its first window is zero-padded.
          const position = end * channels.length - historySamples + (i * channels.length + channel) % historySamples;
          const sample = position < 0 ? 0 : Math.round(channels[position % channels.length]![Math.floor(position / channels.length)]! * 32768);
          const magnitude = Math.abs(sample);
          const distance = scale === 1 ? Math.log10(1 + magnitude) * middle / Math.log10(32768)
            : scale === 2 ? Math.sqrt(magnitude) * middle / Math.sqrt(32767)
              : scale === 3 ? Math.cbrt(magnitude) * middle / Math.cbrt(32767)
                : Math.round(magnitude * middle / 32767);
          const y = Math.trunc(middle - Math.sign(sample) * distance);
          if (y >= 0 && y < height) {
            const offset = (y * width + Math.floor(i / samplesPerColumn)) * 4;
            for (let c = 0; c < 4; c++) {
              data[offset + c] = (draw === 1 ? 0 : data[offset + c]!) + foreground[channel * 4 + c]!;
            }
          }
          if (++work >= 4096) { work = 0; await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        }
      }
      frames.push({ width, height, data, ptsSeconds: pts / rate, durationSeconds: 1 / rate, keyframe: true });
      start = end;
    }
    complete = true;
  } finally {
    budget.releaseMemory(colorBytes + (complete ? 0 : retainedBytes));
  }
  return { ...track, duration: Math.round(frames.at(-1)!.ptsSeconds * rate) + 1 };
}
