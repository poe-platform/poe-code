import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { md5 } from "safe-bash-checksum-engine/md5";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

export async function noiseUniform(
  frames: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const options = Array.from({ length: 5 }, () => ({ seed: -1, strength: 0, flags: 0 }));
  const names = ["all", "c0", "c1", "c2", "c3"];
  const suffixes = { _seed: "seed", _strength: "strength", s: "strength", _flags: "flags", f: "flags" } as const;
  const positional = names.flatMap(name => Object.keys(suffixes).map(suffix => name + suffix));
  let position = 0;
  for (const part of argument ? argument.split(":") : []) {
    const separator = part.indexOf("=");
    const name = separator < 0 ? positional[position++] : part.slice(0, separator).trim();
    const component = names.findIndex(prefix => name?.startsWith(prefix));
    const suffix = name?.slice(names[component]?.length ?? 0);
    if (component < 0 || !suffix || !Object.hasOwn(suffixes, suffix)) throw new Error(`noise: unsupported option ${name}`);
    const key = suffixes[suffix as keyof typeof suffixes];
    const min = key === "seed" ? -1 : 0;
    const max = key === "seed" ? 0x7fffffff : key === "strength" ? 100 : 31;
    const value = parseFilterExpression(separator < 0 ? part : part.slice(separator + 1), "noise", {
      min, max, default: key === "seed" ? -1 : 0, u: 1, t: 2, a: 8, p: 16
    });
    if (!Number.isInteger(value) || value < min || value > max) throw new Error(`noise: invalid ${name}`);
    options[component]![key] = value;
  }
  const all = options[0]!;
  const planes = options.slice(1).map(option => ({
    strength: all.strength || option.strength,
    flags: all.flags || option.flags
  }));
  if (planes.some(plane => plane.strength && ![0, 1, 2, 3, 8, 16].includes(plane.flags))) {
    throw new Error("noise: supported flags are 0, u, t, u+t, a, and p");
  }
  signal?.throwIfAborted();
  budget.checkCpu();
  if (!planes.some(plane => plane.strength)) return frames;

  // FFmpeg n7.0.2 uses 5120 noise bytes and 4096 row shifts per active plane.
  // Reserve the tables and AVLFG/MD5 scratch space before allocating them.
  const temporaryBytes = planes.reduce((bytes, plane) => bytes + (plane.strength
    ? 5120 + 4096 * 2 + 256 + (plane.flags & 8 ? 4096 * 3 * 2 : 0) : 0), 32);
  let outputBytes = 0;
  try {
    budget.allocateMemory(temporaryBytes);
    const tables: (undefined | { noise: Int8Array; shifts: Uint16Array; history?: Uint16Array | undefined; next: () => number })[] = [];
    let work = 0;
    for (const [component, { strength, flags }] of planes.entries()) {
      if (!strength) { tables.push(undefined); continue; }
      // Upstream replaces component seeds, even when explicitly supplied.
      const seed = (all.seed >= 0 ? all.seed : 123457) + component * 31415;
      let digest: Uint8Array = new Uint8Array(16);
      const state = new Uint32Array(64);
      for (let i = 8; i < 64; i += 4) {
        new DataView(digest.buffer, digest.byteOffset, 16).setUint32(0, seed, true);
        digest[4] = i;
        digest = md5(digest);
        const view = new DataView(digest.buffer, digest.byteOffset, 16);
        for (let j = 0; j < 4; j++) state[i + j] = view.getUint32(j * 4, true);
      }
      let index = 0;
      const next = () => {
        const value = (state[(index - 24) & 63]! + state[(index - 55) & 63]!) >>> 0;
        state[index++ & 63] = value;
        return value;
      };
      const noise = new Int8Array(5120);
      const shifts = new Uint16Array(4096);
      const history = flags & 8 ? new Uint16Array(4096 * 3) : undefined;
      const pattern = [-1, 0, 1, 0];
      for (let i = 0, phase = 0; i < noise.length; i++, phase++) {
        if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        if (flags & 1) {
          noise[i] = Math.floor(strength * next() / 0x100000000) - Math.trunc(strength / 2);
        } else {
          let x1, x2, radius;
          do {
            if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            // Upstream casts UINT_MAX to float, rounding it to 2^32.
            x1 = 2 * next() / 0x100000000 - 1;
            x2 = 2 * next() / 0x100000000 - 1;
            radius = x1 * x1 + x2 * x2;
          } while (radius >= 1);
          let value = x1 * Math.sqrt(-2 * Math.log(radius) / radius) * (strength / Math.sqrt(3));
          if (flags & 16) value = value / 2 + pattern[phase & 3]! * strength * 0.35;
          // av_clipf receives a float before the final integer truncation.
          value = Math.max(-128, Math.min(127, Math.fround(value)));
          noise[i] = Math.trunc(history ? value / 3 : value);
        }
        if (Math.floor(6 * next() / 0x100000000) === 0) phase--;
      }
      for (let i = 0; i < 4096 * 3; i++) {
        if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        const shift = next() & 1023; // Consumed even without averaging.
        if (history) history[i] = shift;
      }
      tables.push({ noise, shifts, history, next });
    }
    const output: MediaVideoFrame[] = [];
    for (const frame of frames) {
      signal?.throwIfAborted();
      budget.checkCpu();
      const source = frame.native;
      if (!source || source.rgba !== frame.data || source.width !== frame.width || source.height !== frame.height ||
        source.format !== 79 || source.pixels.length !== frame.width * frame.height * 4) {
        throw new Error("noise: requires retained 8-bit YUVA444P input");
      }
      const bytes = source.pixels.length + frame.data.length;
      outputBytes += bytes;
      budget.allocateMemory(bytes);
      const pixels = new Uint8Array(source.pixels);
      const { width, height } = frame;
      for (const [plane, table] of tables.entries()) {
        if (!table) continue;
        // Temporal noise consumes all 4096 offsets every frame, even for short images.
        if (output.length === 0 || planes[plane]!.flags & 2) {
          for (let i = 0; i < table.shifts.length; i++) {
            if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            table.shifts[i] = table.next() & 1023;
          }
        }
        for (let y = 0; y < height; y++) {
          const shift = table.shifts[y & 4095]!;
          const offset = (plane * height + y) * width;
          const history = table.history;
          const row = (y & 4095) * 3;
          for (let x = 0; x < width; x++) {
            if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            if (history) {
              const column = x & 4095;
              const noise = table.noise[history[row]! + column]! + table.noise[history[row + 1]! + column]! +
                table.noise[history[row + 2]! + column]!;
              const sample = pixels[offset + x]! << 24 >> 24;
              pixels[offset + x] = sample + ((noise * sample) >> 7);
              // Upstream updates after each 4096-byte chunk. Slot 3 addresses
              // the next row's first history entry; typed storage bounds the final row.
              if (column === 4095 || x === width - 1) history[row + (shift & 3)] = shift;
            } else {
              pixels[offset + x] = Math.max(0, Math.min(255, pixels[offset + x]! + table.noise[shift + (x & 4095)]!));
            }
          }
        }
      }
      const native = { ...source, pixels };
      const data = scaleVideoPicture({ ...frame, native }, width, height)!;
      output.push({ ...frame, data, native: { ...native, rgba: data } });
    }
    outputBytes = 0; // Returned frames retain their reservation.
    return output;
  } finally {
    budget.releaseMemory(temporaryBytes + outputBytes);
  }
}
