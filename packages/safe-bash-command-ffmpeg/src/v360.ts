import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export async function v360(
  frames: MediaVideoFrame[], argument: string, pixelFormat: string | undefined,
  budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  let input = "equirect", output = "c3x2", interpolation = "line";
  const orientation = { h_flip: 0, v_flip: 0, ih_flip: 0, iv_flip: 0, d_flip: 0, yaw: 0, pitch: 0, roll: 0 };
  let position = 0;
  for (const part of argument ? argument.split(":") : []) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? ["input", "output", "interp"][position++] : part.slice(0, separator).trim();
    const value = (separator < 0 ? part : part.slice(separator + 1)).trim();
    if (key === "input") input = value;
    else if (key === "output") output = value;
    else if (key === "interp") interpolation = value;
    else if (key === "h_flip" || key === "v_flip" || key === "ih_flip" || key === "iv_flip" ||
      key === "d_flip" || key === "yaw" || key === "pitch" || key === "roll") {
      const number = parseFilterExpression(value, "v360", { true: 1, false: 0 });
      const allowed = key === "yaw" ? [0, 90, 180] : key === "pitch" || key === "roll" ? [0, 180] : [0, 1];
      if (!value || !allowed.includes(number)) throw new Error(`v360: unsupported ${key}`);
      orientation[key] = number;
    } else throw new Error(`v360: unsupported option ${key}`);
  }
  if (!["equirect", "e"].includes(input) || !["equirect", "e"].includes(output) ||
    !["nearest", "near"].includes(interpolation)) {
    throw new Error("v360: requires equirectangular input/output and nearest interpolation");
  }
  if (Object.values(orientation).filter(Boolean).length > 1) {
    throw new Error("v360: combined orientations are unsupported");
  }
  if (pixelFormat !== "gbrp") throw new Error("v360: requires 8-bit GBRP input");
  const horizontal = Boolean(orientation.h_flip || orientation.ih_flip || orientation.d_flip || orientation.pitch || orientation.roll);
  const vertical = Boolean(orientation.v_flip || orientation.iv_flip || orientation.pitch || orientation.roll);
  const turn = orientation.d_flip || orientation.pitch ? 0.5 : orientation.yaw / 360;
  const result: MediaVideoFrame[] = [];
  let retained = 0;
  let work = 0;
  try {
    for (const frame of frames) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      const { width, height } = frame;
      if (frame.data.length !== width * height * 4 || !Number.isInteger(width * turn)) {
        throw new Error("v360: requires complete GBRP frames and an integral pixel turn");
      }
      if (!horizontal && !vertical && !turn) { result.push(frame); continue; }
      // GBRP is represented losslessly as RGBA by the rawvideo decoder. Permute
      // those pixels directly; the encoder restores the three original planes.
      retained += frame.data.length;
      budget.allocateMemory(frame.data.length);
      const data = new Uint8Array(frame.data.length);
      for (let y = 0; y < height; y++) {
        const sourceRow = (vertical ? height - 1 - y : y) * width;
        for (let x = 0; x < width; x++) {
          if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          const sourceX = ((horizontal ? width - 1 - x : x) + width * turn) % width;
          const source = (sourceRow + sourceX) * 4;
          const destination = (y * width + x) * 4;
          for (let channel = 0; channel < 4; channel++) data[destination + channel] = frame.data[source + channel]!;
        }
      }
      const transformed = { ...frame, data };
      delete transformed.native;
      result.push(transformed);
    }
    return result;
  } catch (error) {
    budget.releaseMemory(retained);
    throw error;
  }
}
