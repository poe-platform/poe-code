import type { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { md5 } from "safe-bash-checksum-engine/md5";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export async function audioPermissions(
  argument: string, frameCount: number, budget: MediaBudgetTracker,
  diagnostics: { logLevel: number; write: (text: string) => Promise<void> }, signal?: AbortSignal
): Promise<void> {
  let mode = 0, seed = -1;
  for (const [index, part] of (argument ? argument.split(":") : []).entries()) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? ["mode", "seed"][index] : part.slice(0, separator);
    if (key !== "mode" && key !== "seed") throw new Error(`aperms: unsupported option ${key}`);
    const value = separator < 0 ? part : part.slice(separator + 1);
    const min = key === "mode" ? 0 : -1;
    const max = key === "mode" ? 4 : 0xffffffff;
    const parsed = parseFilterExpression(value, "aperms", key === "mode"
      ? { none: 0, ro: 1, rw: 2, toggle: 3, random: 4, min, max, default: 0 }
      : { min, max, default: -1 });
    if (!Number.isInteger(parsed) || parsed < min || parsed > max) throw new RangeError(`aperms: invalid ${key}`);
    if (key === "mode") mode = parsed;
    else seed = parsed;
  }
  signal?.throwIfAborted();
  budget.checkCpu();
  // Fixed AVLFG state, MD5 scratch and one diagnostic; no per-frame PCM copy.
  const scratchBytes = 512;
  budget.allocateMemory(scratchBytes);
  try {
    if (seed === -1) seed = Math.floor(Math.random() * 0x100000000);
    const state = new Uint32Array(64);
    let digest: Uint8Array = new Uint8Array(16);
    // FFmpeg av_lfg_init seeds words 8..63 from successive MD5 digests.
    for (let i = 8; i < 64; i += 4) {
      new DataView(digest.buffer, digest.byteOffset, 16).setUint32(0, seed, true);
      digest[4] = i;
      digest = md5(digest);
      const view = new DataView(digest.buffer, digest.byteOffset, 16);
      for (let j = 0; j < 4; j++) state[i + j] = view.getUint32(j * 4, true);
    }
    let reportBytes = 0;
    if (diagnostics.logLevel >= 32) {
      const report = `[aperms] random seed: 0x${seed.toString(16).padStart(8, "0")}\n`;
      reportBytes += report.length;
      budget.checkOutputBytes(reportBytes);
      await diagnostics.write(report);
    }
    for (let frame = 0; frame < frameCount; frame++) {
      signal?.throwIfAborted();
      budget.checkCpu();
      if (frame % 256 === 0) await yieldTurn(signal);
      let writable = mode !== 1 && mode !== 3;
      if (mode === 4) {
        const value = (state[(frame - 24) & 63]! + state[(frame - 55) & 63]!) >>> 0;
        state[frame & 63] = value;
        writable = (value & 1) !== 0;
      }
      // This eager PCM pipeline owns its input buffers. Permissions do not change
      // samples; downstream sample transforms already allocate their own output.
      if (diagnostics.logLevel >= 40) {
        const report = `[aperms] RW -> ${writable ? "RW (no-op)" : "RO"}\n`;
        reportBytes += report.length;
        budget.checkOutputBytes(reportBytes);
        await diagnostics.write(report);
      }
    }
  } finally {
    budget.releaseMemory(scratchBytes);
  }
}
