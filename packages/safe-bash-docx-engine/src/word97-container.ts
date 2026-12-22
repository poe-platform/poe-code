import type { DocumentBudget } from "./budget.js";
import { UnsupportedProfileError } from "./package-xml.js";

/** Fixed-stream Word containers: preserve allocation, directories and opaque metadata. */
export class Word97Container {
  readonly streams = new Map<string, Uint8Array>();
  readonly #sectors = new Map<string, number[]>();
  constructor(readonly bytes: Uint8Array, budget: DocumentBudget) {
    const reject = (): never => { throw new UnsupportedProfileError("Unsupported Word97 compound container."); };
    if (bytes.length < 512 || bytes.length % 512 || ![0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((value, index) => bytes[index] === value)) reject();
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const u16 = (at: number) => view.getUint16(at, true), u32 = (at: number) => view.getUint32(at, true);
    if (u16(26) !== 3 || u16(28) !== 0xfffe || u16(30) !== 9 || u16(32) !== 6 ||
      u32(40) !== 0 || u32(56) !== 4096 || u32(72) !== 0 || u32(68) !== 0xfffffffe) reject();
    const sectors = bytes.length / 512 - 1, fatCount = u32(44);
    if (!fatCount || fatCount > 109 || fatCount > sectors || sectors > fatCount * 128) reject();
    budget.charge("retainedBytes", bytes.length * 3 + sectors * 32);
    budget.charge("work", bytes.length);
    const occupied = new Set<number>(), fats: number[] = [];
    const claim = (id: number) => { if (id >= sectors || occupied.has(id)) reject(); occupied.add(id); };
    for (let index = 0; index < 109; index++) {
      const id = u32(76 + index * 4);
      if (index < fatCount) { claim(id); fats.push(id); }
      else if (id !== 0xffffffff) reject();
    }
    const next = (id: number) => u32((fats[Math.floor(id / 128)]! + 1) * 512 + id % 128 * 4);
    for (const id of fats) if (next(id) !== 0xfffffffd) reject();
    const chain = (id: number, size?: number) => {
      const result: number[] = [];
      while (id !== 0xfffffffe) { claim(id); result.push(id); id = next(id); }
      if (size !== undefined && result.length !== Math.ceil(size / 512)) reject();
      return result;
    };
    const collect = (ids: number[], size = ids.length * 512) => {
      const result = new Uint8Array(size);
      ids.forEach((id, index) => result.set(bytes.subarray((id + 1) * 512, (id + 1) * 512 + Math.min(512, size - index * 512)), index * 512));
      return result;
    };
    const directory = collect(chain(u32(48)));
    const dir = new DataView(directory.buffer);
    if (directory.length < 128 || directory[66] !== 5) reject();
    const sizeAt = (at: number) => { if (dir.getUint32(at + 124, true)) reject(); return dir.getUint32(at + 120, true); };
    const mini = collect(chain(dir.getUint32(116, true), sizeAt(0)), sizeAt(0));
    const miniFat = collect(chain(u32(60), u32(64) * 512));
    const miniView = new DataView(miniFat.buffer), miniUsed = new Set<number>();
    const seen = new Set<number>([0]), pending = [dir.getUint32(76, true)];
    const allowed = new Set(["WordDocument", "0Table", "1Table", "\x01CompObj", "\x01Ole", "\x05SummaryInformation", "\x05DocumentSummaryInformation"]);
    while (pending.length) {
      const id = pending.pop()!;
      if (id === 0xffffffff) continue;
      if (id >= directory.length / 128 || seen.has(id)) reject();
      seen.add(id);
      const at = id * 128, nameBytes = dir.getUint16(at + 64, true);
      if (directory[at + 66] !== 2 || dir.getUint32(at + 76, true) !== 0xffffffff ||
        nameBytes < 2 || nameBytes > 64 || nameBytes % 2 || dir.getUint16(at + nameBytes - 2, true)) reject();
      const name = new TextDecoder("utf-16le", { fatal: true }).decode(directory.subarray(at, at + nameBytes - 2));
      if (!allowed.has(name) || this.streams.has(name)) reject();
      pending.push(dir.getUint32(at + 68, true), dir.getUint32(at + 72, true));
      const size = sizeAt(at), first = dir.getUint32(at + 116, true);
      if (size > bytes.length) reject();
      if (size >= 4096) {
        const ids = chain(first, size);
        this.#sectors.set(name, ids);
        this.streams.set(name, collect(ids, size));
      } else {
        const result = new Uint8Array(size);
        let current = first, used = 0;
        while (current !== 0xfffffffe) {
          if (current >= mini.length / 64 || current >= miniFat.length / 4 || miniUsed.has(current) || used >= size) reject();
          miniUsed.add(current);
          const count = Math.min(64, size - used);
          result.set(mini.subarray(current * 64, current * 64 + count), used);
          used += count; current = miniView.getUint32(current * 4, true);
        }
        if (used !== size) reject();
        this.streams.set(name, result);
      }
    }
    for (let id = 1; id < directory.length / 128; id++) if (directory[id * 128 + 66] && !seen.has(id)) reject();
    for (const name of ["WordDocument", this.streams.has("1Table") ? "1Table" : "0Table"])
      if (!this.#sectors.has(name)) reject();
  }

  replace(changed: ReadonlyMap<string, Uint8Array>): Uint8Array {
    const result = new Uint8Array(this.bytes);
    for (const [name, bytes] of changed) {
      const sectors = this.#sectors.get(name);
      if (!sectors || bytes.length !== this.streams.get(name)?.length)
        throw new UnsupportedProfileError("Word97 replacement requires retained stream sizes.");
      sectors.forEach((id, index) => result.set(bytes.subarray(index * 512, (index + 1) * 512), (id + 1) * 512));
    }
    return result;
  }
}
