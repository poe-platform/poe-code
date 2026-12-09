import { vi } from "vitest";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import type { MemoryFileSystemOptions } from "../../src/fs/memory/limits.js";
import { MemoryLedger } from "../../src/fs/memory/ledger.js";
import type { FuseFileSystem } from "../../src/contracts/fuse.js";

export const memoryLedgers = new WeakMap<FuseFileSystem, MemoryLedger>();

export function createTrackedMemoryFuseFileSystem(options: MemoryFileSystemOptions = {}): FuseFileSystem {
  const captured: MemoryLedger[] = [];
  const reserve = MemoryLedger.prototype.reserve;
  const capture = vi.spyOn(MemoryLedger.prototype, "reserve").mockImplementation(function(this: MemoryLedger, ...args) {
    captured[0] = this;
    return reserve.apply(this, args);
  });
  try {
    const core = createMemoryFuseFileSystem(options);
    const ledger = captured[0];
    if (!ledger) throw new Error("Memory construction did not reserve its root");
    memoryLedgers.set(core, ledger);
    return core;
  } finally { capture.mockRestore(); }
}

export function memoryUsage(core: FuseFileSystem): readonly [number, number] {
  const ledger = memoryLedgers.get(core)!;
  return [Reflect.get(ledger, "retainedBytes"), Reflect.get(ledger, "metadataUnits")];
}
