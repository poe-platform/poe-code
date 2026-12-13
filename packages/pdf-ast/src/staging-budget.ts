import type { FuseFileSystem, FuseInode } from "@poe-code/safe-fs/contracts";
import type { PdfIndexStorage } from "./cos/object-index.js";
import { PdfError } from "./errors.js";

/** Shared admission for anonymous PDF scratch. Uncertain write or cleanup
 * failures keep their reservations until both handle and inode retire. */
export class PdfStagingStorage implements PdfIndexStorage {
  readonly fs: FuseFileSystem;
  readonly directory: string;
  readonly memoryBudget: PdfIndexStorage["memoryBudget"];
  private live = 0;
  get liveBytes(): number { return this.live; }

  constructor(storage: PdfIndexStorage, readonly maxBytes = Infinity) {
    if (maxBytes !== Infinity && (!Number.isSafeInteger(maxBytes) || maxBytes < 0)) throw new RangeError("Invalid PDF staging byte limit");
    this.directory = storage.directory;
    this.memoryBudget = storage.memoryBudget;
    const fs = storage.fs;
    const files = new Map<FuseInode, { size: number; handles: number; references: number }>();
    const retire = (ino: FuseInode) => {
      const file = files.get(ino);
      if (file && !file.handles && !file.references) { this.live -= file.size; files.delete(ino); }
    };
    const overrides: Partial<FuseFileSystem> = {
      ...(fs.createAnonymous ? { createAnonymous: async (...args: Parameters<NonNullable<FuseFileSystem["createAnonymous"]>>) => {
        const file = await fs.createAnonymous!(...args);
        files.set(file.ino, { size: 0, handles: 1, references: 1 });
        return file;
      } } : {}),
      ...(fs.write ? { write: async (...args: Parameters<NonNullable<FuseFileSystem["write"]>>) => {
        const file = files.get(args[0]);
        if (file) {
          const end = args[2] + BigInt(args[3].length);
          const growth = end > BigInt(file.size) ? end - BigInt(file.size) : 0n;
          if (growth > BigInt(Math.min(this.maxBytes, Number.MAX_SAFE_INTEGER) - this.live)) throw new PdfError("E_LIMIT", "PDF aggregate staging byte limit exceeded");
          this.live += Number(growth); file.size += Number(growth);
        }
        return fs.write!(...args);
      } } : {}),
      async release(...args) {
        await fs.release(...args);
        const file = files.get(args[0]); if (file) file.handles--;
        retire(args[0]);
      },
      async forget(...args) {
        await fs.forget(...args);
        const file = files.get(args[0]); if (file) file.references -= args[1];
        retire(args[0]);
      },
    };
    this.fs = new Proxy(Object.create(fs) as FuseFileSystem, {
      get(_target, key) {
        const override = Reflect.get(overrides, key);
        if (override !== undefined) return override;
        const value = Reflect.get(fs, key, fs);
        return typeof value === "function" ? value.bind(fs) : value;
      },
    });
  }
}
