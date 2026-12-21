import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterBoolean } from "./filter-boolean.js";

export function parseAlphamergeGraph(graph: string, maps: string[]) {
  let expression = graph.trim();
  const labels: string[] = [];
  while (expression.startsWith("[")) {
    const end = expression.indexOf("]");
    if (end < 0) return undefined;
    labels.push(expression.slice(1, end));
    expression = expression.slice(end + 1).trim();
  }
  const name = expression.split("=", 1)[0]!.split("[", 1)[0]!.split(",", 1)[0]!.split("@", 1)[0]!.trim();
  if (name !== "alphamerge") return undefined;
  if (expression.endsWith("]")) {
    const start = expression.lastIndexOf("[");
    const output = expression.slice(start);
    if (start < 0 || output === "[]" || maps.length !== 1 || maps[0] !== output) {
      throw new Error("alphamerge: output label must be mapped exactly once");
    }
    expression = expression.slice(0, start).trim();
  } else if (maps.length) throw new Error("alphamerge: unsupported output map");
  let shortest = false, repeatLast = true, eofAction = "repeat", nearest = false;
  const [filter, ...arguments_] = expression.split("=");
  if (filter !== "alphamerge") throw new Error("alphamerge: unsupported filter expression");
  for (const option of (arguments_.length ? arguments_.join("=").split(":") : [])) {
    const [key, value, ...extra] = option.split("=");
    if (extra.length || !value) throw new Error(`alphamerge: unsupported option ${option}`);
    if (key === "shortest") shortest = parseFilterBoolean(value, "alphamerge: invalid shortest");
    else if (key === "repeatlast") repeatLast = parseFilterBoolean(value, "alphamerge: invalid repeatlast");
    else if (key === "eof_action" && ["repeat", "endall", "pass", "0", "1", "2"].includes(value)) eofAction = value;
    else if (key === "ts_sync_mode" && ["default", "nearest", "0", "1"].includes(value)) nearest = value === "nearest" || value === "1";
    else throw new Error(`alphamerge: unsupported option ${option}`);
  }
  repeatLast &&= eofAction !== "pass" && eofAction !== "2";
  if (!labels.length) labels.push("0:v", "1:v");
  if (labels.length !== 2) throw new Error("alphamerge: expected two video inputs");
  const inputs = labels.map(label => {
    const [input, selector, ordinal = "0", ...extra] = label.split(":");
    if (selector !== "v" || extra.length || ![input, ordinal].every(value =>
      value && [...value].every(char => char >= "0" && char <= "9") && Number.isSafeInteger(Number(value)))) {
      throw new Error(`alphamerge: invalid video input label ${label}`);
    }
    return { input: Number(input), ordinal: Number(ordinal) };
  });
  return { inputs, repeatLast, nearest, shortest: shortest || repeatLast && (eofAction === "endall" || eofAction === "1") };
}

export async function alphamerge(
  frames: MediaVideoFrame[], mattes: MediaVideoFrame[], repeatLast: boolean, budget: MediaBudgetTracker, signal?: AbortSignal, shortest = false, nearest = false
): Promise<MediaVideoFrame[]> {
  const output: MediaVideoFrame[] = [];
  let matteIndex = -1, retained = 0;
  const lastMattePts = mattes.at(-1)?.ptsSeconds ?? -Infinity;
  try {
    for (let index = 0; index < frames.length || repeatLast && !shortest && matteIndex + 1 < mattes.length; index++) {
      const frame = frames[index] ?? frames.at(-1);
      if (!frame) break;
      // Main timestamps drive output until EOF; remaining matte timestamps then
      // drive repetitions of the final main picture.
      const timing = frames[index] ?? mattes[matteIndex + 1]!;
      await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted();
      if (shortest && timing.ptsSeconds > lastMattePts + 1e-9) break;
      while (mattes[matteIndex + 1]) {
        const next = mattes[matteIndex + 1]!, previous = mattes[matteIndex];
        // An exact midpoint keeps the earlier matte. A future first matte
        // cannot be selected before its stream starts.
        if (next.ptsSeconds > timing.ptsSeconds + 1e-9 && !(nearest && previous &&
            next.ptsSeconds - timing.ptsSeconds < timing.ptsSeconds - previous.ptsSeconds - 1e-9)) break;
        matteIndex++;
        if (matteIndex % 4096 === 0) { await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted(); }
      }
      const matte = mattes[matteIndex];
      // Framesync ends one shared clock tick after the final matte timestamp.
      if (!matte || !repeatLast && timing.ptsSeconds > lastMattePts + 1e-9) {
        output.push(frame);
        continue;
      }
      if (frame.width !== matte.width || frame.height !== matte.height) {
        throw new Error("alphamerge: inputs must have matching dimensions");
      }
      budget.recordFrame(frame.width, frame.height);
      retained += frame.data.byteLength;
      budget.allocateMemory(frame.data.byteLength);
      const data = new Uint8Array(frame.data.byteLength);
      for (let start = 0; start < frame.width * frame.height; start += 4096) {
        await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted();
        const end = Math.min(start + 4096, frame.width * frame.height);
        data.set(frame.data.subarray(start * 4, end * 4), start * 4);
        for (let pixel = start; pixel < end; pixel++) data[pixel * 4 + 3] = matte.data[pixel * 4]!;
      }
      // The original native planes contain the old alpha and must not reach encoders.
      const merged = { ...frame, data, ptsSeconds: timing.ptsSeconds };
      delete merged.native;
      output.push(merged);
    }
    retained = 0;
    return output;
  } finally { budget.releaseMemory(retained); }
}
