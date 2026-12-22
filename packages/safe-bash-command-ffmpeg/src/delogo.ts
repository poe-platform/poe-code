import { type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterBoolean } from "./filter-boolean.js";
import { parseFilterExpression } from "./filter-expression.js";

export async function delogo(
  frames: MediaVideoFrame[], argument: string, pixelFormat: string | undefined,
  budget: MediaBudgetTracker, signal?: AbortSignal, sar = 1
): Promise<MediaVideoFrame[]> {
  const options = { x: "-1", y: "-1", w: "-1", h: "-1", show: "0" };
  let position = 0;
  const parts = argument ? argument.split(":") : [];
  if (parts.at(-1) === "") parts.pop();
  for (const part of parts) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? ["x", "y", "w", "h", "show"][position++] : part.slice(0, separator).trim();
    if (key !== "x" && key !== "y" && key !== "w" && key !== "h" && key !== "show") {
      throw new Error(`delogo: unsupported option ${key}`);
    }
    options[key] = (separator < 0 ? part : part.slice(separator + 1)).trim();
  }
  const show = parseFilterBoolean(options.show, "delogo: invalid show boolean");
  budget.allocateMemory(frames.length * 8);
  const output: MediaVideoFrame[] = [];
  for (const [n, frame] of frames.entries()) {
    await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
    const retained = frame.native;
    const native = retained?.rgba === frame.data && retained.width === frame.width && retained.height === frame.height
      ? retained : undefined;
    if (native ? native.format !== 8 : pixelFormat !== "gray" && pixelFormat !== "gray8") {
      throw new Error("delogo: requires 8-bit grayscale input");
    }
    const geometry = [options.x, options.y, options.w, options.h].map(text => {
      const value = parseFilterExpression(text, "delogo", { n, t: frame.ptsSeconds });
      if (!text || !Number.isFinite(value) || value < 1 || value > 2147483647) {
        throw new Error("delogo: invalid logo rectangle");
      }
      return Math.trunc(value);
    });
    const [x, y, width, height] = geometry as [number, number, number, number];
    // The outside edge supplies the samples; the outline belongs inside the rectangle.
    const left = x - 1, right = x + width, top = y - 1, bottom = y + height;
    if (right >= frame.width || bottom >= frame.height) throw new Error("delogo: logo area is outside of the frame");
    budget.recordFrame(frame.width, frame.height);
    budget.allocateMemory(frame.data.byteLength);
    const data = new Uint8Array(frame.data.byteLength);
    for (let offset = 0; offset < data.length; offset += 65536) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      data.set(frame.data.subarray(offset, offset + 65536), offset);
    }
    const read = (px: number, py: number) => frame.data[(py * frame.width + px) * 4]!;
    let work = 0;
    for (let py = y; py < bottom; py++) {
      const leftSum = read(left, py - 1) + read(left, py) + read(left, py + 1);
      const rightSum = read(right, py - 1) + read(right, py) + read(right, py + 1);
      for (let px = x; px < right; px++) {
        if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        let value = 0;
        if (!show || (px !== x && px !== right - 1 && py !== y && py !== bottom - 1)) {
          // Multiplying inverse-distance weights by their common denominator
          // keeps square-pixel interpolation and half-up rounding exact.
          const wl = (right - px) * (py - top) * (bottom - py);
          const wr = (px - left) * (py - top) * (bottom - py);
          const wt = (px - left) * (right - px) * (bottom - py) * sar;
          const wb = (px - left) * (right - px) * (py - top) * sar;
          const topSum = read(px - 1, top) + read(px, top) + read(px + 1, top);
          const bottomSum = read(px - 1, bottom) + read(px, bottom) + read(px + 1, bottom);
          value = Math.floor((leftSum * wl + rightSum * wr + topSum * wt + bottomSum * wb) /
            (3 * (wl + wr + wt + wb)) + 0.5);
        }
        const offset = (py * frame.width + px) * 4;
        data[offset] = data[offset + 1] = data[offset + 2] = value;
      }
    }
    const filtered = { ...frame, data };
    delete filtered.native;
    output.push(filtered);
  }
  return output;
}
