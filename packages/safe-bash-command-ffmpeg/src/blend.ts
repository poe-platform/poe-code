import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

export function blendSample(first: number, second: number, mode: number, maximum: number): number {
  return mode === 13 ? Math.floor(first * second / maximum) : mode === 0 ? first :
    mode === 1 ? Math.min(maximum, first + second) : mode === 3 ? Math.floor((first + second) / 2) : Math.abs(first - second);
}

export function parseBlendGraph(graph: string, maps: string[]) {
  let expression = graph.trim();
  const labels: string[] = [];
  while (expression.startsWith("[")) {
    const end = expression.indexOf("]");
    if (end < 0) return undefined;
    labels.push(expression.slice(1, end));
    expression = expression.slice(end + 1).trim();
  }
  const name = expression.split("=", 1)[0]!.split("[", 1)[0]!.split(",", 1)[0]!.split("@", 1)[0]!.trim();
  if (name !== "blend") return undefined;
  if (expression.endsWith("]")) {
    const start = expression.lastIndexOf("[");
    const output = expression.slice(start);
    if (start < 0 || output === "[]" || maps.length !== 1 || maps[0] !== output) {
      throw new Error("blend: output label must be mapped exactly once");
    }
    expression = expression.slice(0, start).trim();
  } else if (maps.length) throw new Error("blend: unsupported output map");
  if (!labels.length) labels.push("0:v", "1:v");
  if (labels.length !== 2) throw new Error("blend: expected two video inputs");
  const inputs = labels.map(label => {
    const [input, selector, ordinal = "0", ...extra] = label.split(":");
    if (selector !== "v" || extra.length || ![input, ordinal].every(value =>
      value && [...value].every(char => char >= "0" && char <= "9") && Number.isSafeInteger(Number(value)))) {
      throw new Error(`blend: invalid video input label ${label}`);
    }
    return { input: Number(input), ordinal: Number(ordinal) };
  });
  if (expression.includes(";") || expression.includes("[") || expression.includes("]")) {
    throw new Error("blend: unsupported filter graph");
  }
  return { inputs, expression };
}

export async function blendFrames(
  top: MediaVideoFrame[], bottom: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const modeKeys = ["c0_mode", "c1_mode", "c2_mode", "c3_mode", "all_mode"];
  const opacityKeys = ["c0_opacity", "c1_opacity", "c2_opacity", "c3_opacity", "all_opacity"];
  const modes = [0, 0, 0, 0];
  const opacities = [1, 1, 1, 1];
  let allMode: number | undefined;
  let allOpacity = 1;
  const parts = argument ? argument.split(":") : [];
  if (parts.at(-1) === "") parts.pop();
  for (const [index, part] of parts.entries()) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? modeKeys[index] : part.slice(0, separator).trim();
    const value = (separator < 0 ? part : part.slice(separator + 1)).trim();
    if (key && modeKeys.includes(key)) {
      const mode = value === "normal" ? 0 : value === "average" ? 3 : value === "difference" ? 6 : Number(value);
      if (!value || ![0, 3, 6].includes(mode)) throw new Error("blend: only normal, average and difference modes are supported");
      if (key === "all_mode") allMode = mode;
      else modes[modeKeys.indexOf(key)] = mode;
    } else if (key && opacityKeys.includes(key)) {
      const opacity = Number(value);
      if (!value || (opacity !== 0 && opacity !== 1)) throw new Error("blend: only opacity 0 and 1 are supported");
      if (key === "all_opacity") allOpacity = opacity;
      else opacities[opacityKeys.indexOf(key)] = opacity;
    } else throw new Error(`blend: unsupported option ${key ?? part}`);
  }
  if (allMode !== undefined) modes.fill(allMode);
  if (allOpacity === 0) opacities.fill(0);
  if (top.length !== bottom.length) throw new Error("blend: inputs must have matching frame counts");
  const output: MediaVideoFrame[] = [];
  for (const [index, frame] of top.entries()) {
    await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
    const other = bottom[index]!;
    if (frame.width !== other.width || frame.height !== other.height) throw new Error("blend: inputs must have matching dimensions");
    if (Math.abs(frame.ptsSeconds - other.ptsSeconds) > 1e-9 ||
        Math.abs(frame.durationSeconds - other.durationSeconds) > 1e-9) {
      throw new Error("blend: inputs must have matching timestamps and frame durations");
    }
    const source = frame.native;
    const second = other.native;
    if (!source || !second || ![8, 30, 62].includes(source.format) || source.format !== second.format ||
        source.colorspace !== second.colorspace || source.fullRange !== second.fullRange ||
        source.pixels.length !== second.pixels.length || [frame, other].some(input =>
          input.native!.rgba !== input.data || input.native!.width !== input.width || input.native!.height !== input.height)) {
      throw new Error("blend: requires matching native gray, gray16le or yuv420p10le inputs");
    }
    budget.recordFrame(frame.width, frame.height);
    budget.allocateMemory(source.pixels.length + frame.data.length);
    const pixels = new Uint8Array(source.pixels.length);
    const sampleBytes = source.format === 8 ? 1 : 2;
    const lumaSize = frame.width * frame.height * sampleBytes;
    const chromaSize = Math.ceil(frame.width / 2) * Math.ceil(frame.height / 2) * sampleBytes;
    for (let offset = 0; offset < pixels.length; offset += sampleBytes) {
      if (offset % 8192 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      const a = source.pixels[offset]! + (sampleBytes === 2 ? source.pixels[offset + 1]! * 256 : 0);
      const b = second.pixels[offset]! + (sampleBytes === 2 ? second.pixels[offset + 1]! * 256 : 0);
      const component = offset < lumaSize ? 0 : offset < lumaSize + chromaSize ? 1 : 2;
      const mode = modes[component]!;
      const value = opacities[component] === 0 ? (mode === 0 ? b : a) : blendSample(a, b, mode, source.format === 62 ? 1023 : sampleBytes === 2 ? 65535 : 255);
      pixels[offset] = value & 255;
      if (sampleBytes === 2) pixels[offset + 1] = value >> 8;
    }
    const native = { ...source, pixels };
    const data = scaleVideoPicture({ ...frame, native }, frame.width, frame.height)!;
    output.push({ ...frame, data, native: { ...native, rgba: data } });
  }
  return output;
}
