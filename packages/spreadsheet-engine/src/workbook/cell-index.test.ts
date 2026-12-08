import { expect, it, vi } from "vitest";
import { createMemoryFileSystem } from "@poe-code/safe-fs/core";
import { createEngine } from "../engine.js";
import type { CellIndex } from "../contracts.js";

it("indexes unordered and duplicate cells through bounded caller-owned storage", async () => {
  const fs = createMemoryFileSystem(), core = fs.fuse!;
  let persisted = 0, maximum = 0, closed = 0;
  vi.spyOn(fs, "readFile").mockRejectedValue(new Error("whole-file read"));
  vi.spyOn(fs, "writeFile").mockRejectedValue(new Error("whole-file write"));
  const write=core.write!.bind(core),release=core.release.bind(core);
  vi.spyOn(core,'write').mockImplementation(async(...args)=>{persisted+=args[3].length;maximum=Math.max(maximum,args[3].length);return write(...args);});
  vi.spyOn(core,'release').mockImplementation(async(...args)=>{closed++;await release(...args);});
  let saved!: CellIndex;
  const engine = createEngine({ workingFiles: { fs:core, directory: "/", cacheBytes: 32768 }, codecs: [{
    id: "index", description: "fixture", extensions: [], async *writeStream(book, _options, context) {
      const index = saved = await context.createCellIndex!(book.sheets[0]!.cells);
      for (const row of [0, 7999, 127, 1700]) expect(await index.get(row, 0)).toEqual(book.sheets[0]!.cells[7999 - row]);
      expect(await index.get(0, 1)).toBeUndefined();
      await index.close();
      await expect(index.get(0, 0)).rejects.toThrow("closed");
      const last = { ...book.sheets[0]!.cells[0]!, value: { kind: "number" as const, value: 42 } };
      const duplicate = await context.createCellIndex!([book.sheets[0]!.cells[0]!, last]);
      expect(await duplicate.get(last.row, last.column)).toBe(last);
      await duplicate.close();
      yield Uint8Array.of(42);
    }
  }] });
  const operation = { signal: new AbortController().signal };
  const book = await engine.adoptWorkbook({ sheets: [{ id: "s", name: "Data", cells: Array.from({ length: 8000 }, (_, i) =>
    ({ row: 7999 - i, column: 0, value: { kind: "number" as const, value: i } })) }] }, operation);
  await engine.writeWorkbook(book, { kind: "stream", sink: { async write() {} } }, { exportType: "index" }, operation);
  expect(persisted).toBeGreaterThan(32768); expect(maximum).toBeLessThanOrEqual(16384); expect(closed).toBe(1);
  expect(await fs.readdir("/")).toEqual([]);
  await expect(saved.get(0, 0)).rejects.toThrow("closed");
  await engine.dispose();
});

it.each(["write", "cancel"] as const)("retires index storage after %s failure", async failure => {
  const fs = createMemoryFileSystem(), core = fs.fuse!, controller = new AbortController();
  const reason = new Error("index spill failed");
  let closed = 0;
  const release=core.release.bind(core);
  vi.spyOn(core,'write').mockImplementation(async()=>{if(failure==='cancel')controller.abort(reason);throw reason;});
  vi.spyOn(core,'release').mockImplementation(async(...args)=>{closed++;await release(...args);});
  const engine = createEngine({ workingFiles: { fs:core, directory: "/", cacheBytes: 16384 }, codecs: [{
    id: "index", description: "fixture", extensions: [], async *writeStream(book, _options, context) {
      await context.createCellIndex!(book.sheets[0]!.cells);
      yield Uint8Array.of(42);
    }
  }] });
  const book = await engine.adoptWorkbook({ sheets: [{ id: "s", name: "Data", cells: Array.from({ length: 3000 }, (_, row) =>
    ({ row, column: 0, value: { kind: "number" as const, value: row } })) }] }, { signal: controller.signal });
  await expect(engine.writeWorkbook(book, { kind: "stream", sink: { async write() { throw new Error("unexpected output"); } } },
    { exportType: "index" }, { signal: controller.signal })).rejects.toBe(reason);
  expect(closed).toBe(1); expect(await fs.readdir("/")).toEqual([]);
  await engine.dispose();
});
