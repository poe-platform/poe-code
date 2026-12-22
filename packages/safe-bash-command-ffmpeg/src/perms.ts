import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { md5 } from "safe-bash-checksum-engine/md5";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

// Permissions belong to storage: fresh transform outputs are writable, while
// forwarded frames retain the permission of their shared pixel buffer.
const readOnly = new WeakSet<Uint8Array>();

export async function applyFramePermissions(
  frames: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker,
  diagnostics: { logLevel: number; write: (text: string) => Promise<void> }, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  let mode = 0, seed = -1;
  const parts = argument ? argument.split(":") : [];
  if (parts.at(-1) === "") parts.pop();
  for (const [position, part] of parts.entries()) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? ["mode", "seed"][position] : part.slice(0, separator).trim();
    if (key !== "mode" && key !== "seed") throw new Error(`perms: unsupported option ${key}`);
    const value = parseFilterExpression(separator < 0 ? part : part.slice(separator + 1), "perms",
      key === "mode" ? { none: 0, ro: 1, rw: 2, toggle: 3, random: 4 } : {});
    if (!Number.isInteger(value) || value < (key === "mode" ? 0 : -1) || value > (key === "mode" ? 4 : 0xffffffff)) {
      throw new RangeError(`perms: invalid ${key}`);
    }
    if (key === "mode") mode = value;
    else seed = value;
  }
  signal?.throwIfAborted();
  budget.checkCpu();
  if (mode === 0) return frames;
  budget.allocateMemory(64 * 4 + 32 + frames.length * 8);
  const state = new Uint32Array(64);
  if (mode === 4) {
    if (seed === -1) seed = Math.floor(Math.random() * 0x100000000);
    let digest: Uint8Array = new Uint8Array(16);
    // av_lfg_init: MD5 expands the seed into little-endian state words.
    for (let i = 8; i < 64; i += 4) {
      new DataView(digest.buffer, digest.byteOffset, 16).setUint32(0, seed, true);
      digest[4] = i;
      digest = md5(digest);
      const view = new DataView(digest.buffer, digest.byteOffset, 16);
      for (let j = 0; j < 4; j++) state[i + j] = view.getUint32(j * 4, true);
    }
  }
  const output: MediaVideoFrame[] = [];
  for (const [index, frame] of frames.entries()) {
    await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
    const wasWritable = !readOnly.has(frame.data);
    let writable = mode === 2 || mode === 3 && !wasWritable;
    if (mode === 4) {
      const random = (state[(index - 24) & 63]! + state[(index - 55) & 63]!) >>> 0;
      state[index & 63] = random;
      writable = (random & 1) !== 0;
    }
    let result = frame;
    if (writable && !wasWritable) {
      budget.recordFrame(frame.width, frame.height);
      budget.allocateMemory(frame.data.byteLength + (frame.native?.pixels.byteLength ?? 0) + 128);
      const data = new Uint8Array(frame.data.length);
      for (let offset = 0; offset < data.length; offset += 16384) {
        await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        data.set(frame.data.subarray(offset, offset + 16384), offset);
      }
      result = { ...frame, data };
      if (frame.native) {
        const pixels = new Uint8Array(frame.native.pixels.length);
        for (let offset = 0; offset < pixels.length; offset += 16384) {
          await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
          pixels.set(frame.native.pixels.subarray(offset, offset + 16384), offset);
        }
        result = { ...result, native: { ...frame.native, pixels,
          rgba: frame.native.rgba === frame.data ? data : frame.native.rgba } };
      }
    } else if (!writable) readOnly.add(frame.data);
    output.push(result);
    if (diagnostics.logLevel >= 48) {
      await diagnostics.write(`[perms] ${wasWritable ? "RW" : "RO"} -> ${writable ? "RW" : "RO"}\n`);
    }
  }
  budget.releaseMemory(64 * 4 + 32);
  return output;
}
