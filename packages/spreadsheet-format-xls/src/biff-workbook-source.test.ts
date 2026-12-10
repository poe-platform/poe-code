import type { AxisMetadata, Cell } from "@poe-code/spreadsheet-ast";
import { expect, test } from "vitest";
import { createEngine } from "@poe-code/spreadsheet-engine";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createBiffWriter, readBiff, readBiffWorkbookSource } from "./biff.js";
import { xlsFormat } from "./index.js";

const context = { signal: new AbortController().signal, own() {}, environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 2e6, outputBytes: 2e6, cells: 2000, sheets: 10, operations: 100 } };

test.each([7, 8] as const)("replays BIFF%s scalar cells with metadata parity and no resident cell arrays", async revision => {
  const cells = Array.from({ length: 200 }, (_, row) => ({ row, column: 0, value: row % 2 ? { kind: "string" as const, value: `row ${row}` } : { kind: "number" as const, value: row }, format: "0.00" }));
  const bytes = await createBiffWriter(revision)({ sheets: [{ id: "s", name: "Data", cells, rows: cells.map(cell => ({ index: cell.row, sizePoints: 20 })), columns: [{ index: 2, sizePoints: 50 }], view: { marginLeft: 40 } }] }, [], context);
  const expected = await readBiff(bytes, context), fs = createMemoryFuseFileSystem();
  let inspecting = false;
  const engine = createEngine({ workingFiles: { fs, directory: "/", cacheBytes: 16384 }, codecs: [{ id: "fixture", description: "fixture", extensions: [],
    async readSource(range, ctx) {
      const source = await readBiffWorkbookSource(range, ctx); expect(source).toBeDefined();
      expect(source!.metadata).toEqual({ ...expected, sheets: expected.sheets.map(sheet => ({ ...sheet, cells: [], rows: [], columns: [] })) });
      for (let pass = 0; pass < 2; pass++) for (const sheet of expected.sheets) {
        for (const kind of ['rows', 'columns'] as const) {
          let at = 0;
          for await (const axis of source!.axes!(sheet.id, kind)) { inspecting = true; try { expect(axis).toEqual(sheet[kind]![at++]); } finally { inspecting = false; } }
          expect(at).toBe(sheet[kind]?.length ?? 0);
        }
        let at = 0;
        for await (const cell of source!.cells(sheet.id)) { inspecting = true; try { expect(cell).toEqual(sheet.cells[at++]); } finally { inspecting = false; } }
        expect(at).toBe(sheet.cells.length);
      }
      return source!.metadata;
    }
  }] });
  const push = Array.prototype.push, set = Map.prototype.set;
  Map.prototype.set = function(key: unknown, value: unknown) {
    if (value && typeof value === "object" && "index" in value && "sizePoints" in value)
      throw new Error("resident BIFF row map");
    return set.call(this, key, value);
  };
  Array.prototype.push = function(this: unknown[], ...items: unknown[]) {
    if (!inspecting && items.some(item => item && typeof item === "object" && ("cell" in item && "xf" in item || "row" in item && "column" in item && "value" in item)))
      throw new Error("resident BIFF cell array");
    if (!inspecting && items.some(item => item && typeof item === "object" && "index" in item && "sizePoints" in item))
      throw new Error("resident BIFF axis array");
    return push.apply(this, items);
  };
  try { await engine.readWorkbook({ kind: "range", source: { size: bytes.length, async read(position, length) { return bytes.subarray(position, position + length); } } }, { importType: "fixture" }, { signal: context.signal }); }
  finally { Array.prototype.push = push; Map.prototype.set = set; await engine.dispose(); }
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

test("registers BIFF replay and declines formula workbooks", async () => {
  expect(xlsFormat.services.find(service => service.direction === "read")!.readWorkbookSource).toBeTypeOf("function");
  const bytes = await createBiffWriter(8)({ sheets: [{ id: "s", name: "Data", cells: [{ row: 0, column: 0, formula: "=1+1", value: { kind: "number", value: 2 } }] }] }, [], context);
  const fs = createMemoryFuseFileSystem(), engine = createEngine({ workingFiles: { fs, directory: "/" }, codecs: [{ id: "fixture", description: "fixture", extensions: [],
    async readSource(range, ctx) { expect(await readBiffWorkbookSource(range, ctx)).toBeUndefined(); return readBiff(range, ctx); }
  }] });
  const result = await engine.readWorkbook({ kind: "range", source: { size: bytes.length, async read(position, length) { return bytes.subarray(position, position + length); } } }, { importType: "fixture" }, { signal: context.signal });
  expect(result.sheets[0]!.cells[0]!.formula).toBe("=1+1");
  expect(await readFuseDirectory(fs, "/")).toEqual([]); await engine.dispose();
});

test("stages unordered sheet cells independently and preserves negative zero and replay ownership", async () => {
  const { createBiffCellSource } = await import("./biff-cell-source.js");
  const fs = createMemoryFuseFileSystem(); let saved: ReturnType<typeof createBiffCellSource> | undefined;
  const engine = createEngine({ workingFiles: { fs, directory: "/", cacheBytes: 16384 }, codecs: [{ id: "fixture", description: "fixture", extensions: [],
    async readSource(_range, ctx) {
      const source = saved = createBiffCellSource(ctx);
      for (let row = 19; row >= 0; row--) for (const sheet of [1, 0]) await source.append(sheet, { xf: 0, revision: 8, codepage: 1252,
        cell: { row, column: 0, value: { kind: "number", value: row ? sheet * 100 + row : -0 } } });
      await expect(source.append(0, { xf: 0, revision: 8, codepage: 1252, cell: { row: 0, column: 0, value: { kind: "blank" } } })).rejects.toThrow("Duplicate");
      for (let pass = 0; pass < 2; pass++) for (const sheet of [1, 0]) {
        let row = 0;
        for await (const value of source.cells(sheet)) {
          expect(value.cell.row).toBe(row); expect(value.cell.value).toEqual({ kind: "number", value: row ? sheet * 100 + row : -0 });
          value.cell = { row: 999, column: 999, value: { kind: "blank" } }; row++;
        }
        expect(row).toBe(20);
      }
      return { sheets: [] };
    }
  }] });
  await engine.readWorkbook({ kind: "range", source: { size: 0, async read() { return new Uint8Array(); } } }, { importType: "fixture" }, { signal: context.signal });
  await expect(saved!.cells(0).next()).rejects.toThrow("closed");
  expect(await readFuseDirectory(fs, "/")).toEqual([]); await engine.dispose();
});

test("converts scalar BIFF to a slow CSV sink through replay rather than array readers", async () => {
  const { csvFormat } = await import("@poe-code/spreadsheet-format-csv");
  const cells = Array.from({ length: 500 }, (_, row) => ({ row, column: 0, value: { kind: "number" as const, value: row } }));
  const bytes = await createBiffWriter(8)({ sheets: [{ id: "s", name: "Data", cells }] }, [], context);
  const fs = createMemoryFuseFileSystem(), engine = createEngine({ codecs: [], workingFiles: { fs, directory: "/", cacheBytes: 16384 }, formats: [csvFormat,
    { ...xlsFormat, services: xlsFormat.services.map(service => service.direction === "read" ? { ...service, readSource() { throw new Error("array input"); }, read() { throw new Error("buffered input"); } } : service) }
  ] });
  let output = "", pending = 0;
  await engine.convert({ input: { kind: "range", source: { size: bytes.length, async read(position, length) { return bytes.subarray(position, position + Math.min(length, 257)); } } },
    importType: "Gnumeric_Excel:excel", exportType: "Gnumeric_stf:stf_csv", destination: { kind: "stream", sink: { async write(chunk) {
      expect(++pending).toBe(1); expect(chunk.length).toBeLessThanOrEqual(16384); await Promise.resolve(); output += new TextDecoder().decode(chunk); pending--;
    } } } }, { signal: context.signal });
  expect(output).toBe(cells.map(cell => cell.value.value + "\n").join(""));
  expect(await readFuseDirectory(fs, "/")).toEqual([]); await engine.dispose();
});

test.each([2, 3, 4])("replays raw BIFF%i worksheets", async revision => {
  const body = new Uint8Array(revision === 2 ? 9 : 14);
  if (revision === 2) new DataView(body.buffer).setUint16(7, 42, true); else new DataView(body.buffer).setFloat64(6, 42, true);
  const bof = revision === 2 ? 9 : revision === 3 ? 0x209 : 0x409, number = revision === 2 ? 2 : 0x203;
  const bytes = Uint8Array.from([bof & 255, bof >> 8, 4, 0, 0, 0, 16, 0, number & 255, number >> 8, body.length, 0, ...body, 10, 0, 0, 0]);
  const expected = await readBiff(bytes, context), fs = createMemoryFuseFileSystem();
  const engine = createEngine({ workingFiles: { fs, directory: "/" }, codecs: [{ id: "fixture", description: "fixture", extensions: [], async readSource(range, ctx) {
    const source = (await readBiffWorkbookSource(range, ctx))!;
    const cells: Cell[] = []; for await (const cell of source.cells(source.metadata.sheets[0]!.id)) cells.push(cell);
    const rows: AxisMetadata[] = [], columns: AxisMetadata[] = [];
    for await (const axis of source.axes!(source.metadata.sheets[0]!.id, 'rows')) rows.push(axis);
    for await (const axis of source.axes!(source.metadata.sheets[0]!.id, 'columns')) columns.push(axis);
    expect({ ...source.metadata, sheets: source.metadata.sheets.map(sheet => ({ ...sheet, cells, rows, columns })) }).toEqual({ ...expected, sheets: expected.sheets.map(sheet => ({ ...sheet, rows: sheet.rows ?? [], columns: sheet.columns ?? [] })) });
    return source.metadata;
  } }] });
  await engine.readWorkbook({ kind: "range", source: { size: bytes.length, async read(position, length) { return bytes.subarray(position, position + length); } } }, { importType: "fixture" }, { signal: context.signal });
  expect(await readFuseDirectory(fs, "/")).toEqual([]); await engine.dispose();
});

test.each(["xor", "rc4", "rc4-cryptoapi-128-properties"])("replays encrypted %s scalar cells with properties", async encryption => {
  const ctx = { ...context, password: { async read() { return encryption === "xor" ? new Uint8Array([112, 97, 115, 115]) : "password"; } },
    entropy: { async read({ length }: { length: number }) { return Uint8Array.from({ length }, (_, i) => i + 1); } } };
  const bytes = await createBiffWriter(8)({ properties: { title: "private" }, sheets: [{ id: "s", name: "Data", cells: [{ row: 0, column: 0, value: { kind: "string", value: "private text" } }] }] }, [`encryption=${encryption}`], ctx);
  const expected = await readBiff(bytes, ctx), fs = createMemoryFuseFileSystem();
  const engine = createEngine({ password: ctx.password, workingFiles: { fs, directory: "/" }, codecs: [{ id: "fixture", description: "fixture", extensions: [], async readSource(range, ctx) {
    const source = (await readBiffWorkbookSource(range, ctx))!;
    expect(source.metadata.properties).toEqual(expected.properties);
    for await (const cell of source.cells(source.metadata.sheets[0]!.id)) expect(cell).toEqual(expected.sheets[0]!.cells[0]);
    return source.metadata;
  } }] });
  await engine.readWorkbook({ kind: "range", source: { size: bytes.length, async read(position, length) { return bytes.subarray(position, position + length); } } }, { importType: "fixture" }, { signal: context.signal });
  expect(await readFuseDirectory(fs, "/")).toEqual([]); await engine.dispose();
});

test.each(["read", "sink", "cancel"])("retires staged replay after %s failure", async mode => {
  const { csvFormat } = await import("@poe-code/spreadsheet-format-csv");
  const cells = Array.from({ length: 100 }, (_, row) => ({ row, column: 0, value: { kind: "number" as const, value: row } }));
  const bytes = await createBiffWriter(8)({ sheets: [{ id: "s", name: "Data", cells }] }, [], context);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("replay failure");
  const engine = createEngine({ workingFiles: { fs, directory: "/", cacheBytes: 16384 }, formats: [xlsFormat, csvFormat] });
  await expect(engine.convert({ input: { kind: "range", source: { size: bytes.length, async read(position, length) {
    if (mode === "read" && position > 1024) throw reason; return bytes.subarray(position, position + length);
  } } }, importType: "Gnumeric_Excel:excel", exportType: "Gnumeric_stf:stf_csv", destination: { kind: "stream", sink: { async write() {
    if (mode === "cancel") controller.abort(reason); else throw reason;
  } } } }, { signal: controller.signal })).rejects.toBe(reason);
  expect(await readFuseDirectory(fs, "/")).toEqual([]); await engine.dispose();
});


test("preserves inferred row timing and insertion order across later ROW and default-height records", async () => {
  const record = (opcode: number, body: Uint8Array) => [opcode & 255, opcode >> 8, body.length & 255, body.length >> 8, ...body];
  const number = (row: number) => { const body = new Uint8Array(14), view = new DataView(body.buffer); view.setUint16(0, row, true); view.setFloat64(6, row, true); return record(0x203, body); };
  const row = new Uint8Array(16), view = new DataView(row.buffer);
  view.setUint16(0, 2, true); view.setUint16(6, 300, true); view.setUint16(12, 0x60, true);
  const bytes = Uint8Array.from([...record(0x809, Uint8Array.of(0, 6, 16, 0)), ...number(2), ...number(0),
    ...record(0x208, row), ...record(0x225, Uint8Array.of(0, 0, 144, 1)), ...number(9), ...record(10, new Uint8Array())]);
  const expected = await readBiff(bytes, context);
  expect(expected.sheets[0]!.rows!.map(row => [row.index, row.sizePoints, row.hidden])).toEqual([[2, 15, true], [0, 12.75, undefined]]);
  const fs = createMemoryFuseFileSystem(), engine = createEngine({ workingFiles: { fs, directory: "/", cacheBytes: 16384 }, codecs: [{ id: "fixture", description: "fixture", extensions: [],
    async readSource(range, ctx) {
      const source = (await readBiffWorkbookSource(range, ctx))!;
      expect(source.metadata.sheets[0]!.rows).toEqual([]);
      const rows: AxisMetadata[] = [];
      for await (const row of source.axes!(source.metadata.sheets[0]!.id, 'rows')) rows.push(row);
      expect(rows).toEqual(expected.sheets[0]!.rows);
      return source.metadata;
    }
  }] });
  try { await engine.readWorkbook({ kind: "range", source: { size: bytes.length, async read(position, length) { return bytes.subarray(position, position + length); } } }, { importType: "fixture" }, { signal: context.signal }); }
  finally { await engine.dispose(); }
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});


test("keeps staged row order, updates and ownership across sheet and cache boundaries", async () => {
  const { createBiffCellSource } = await import("./biff-cell-source.js");
  const fs = createMemoryFuseFileSystem(); let saved: ReturnType<ReturnType<typeof createBiffCellSource>["rows"]> | undefined;
  let reads = 0, writes = 0, pending = 0;
  const engine = createEngine({ workingFiles: { fs, directory: "/", cacheBytes: 16384 }, codecs: [{ id: "fixture", description: "fixture", extensions: [],
    async readSource(_range, ctx) {
      const source = createBiffCellSource({ ...ctx, createWorkingStorage() {
        const store = ctx.createWorkingStorage!();
        return { ...store, async read(position, length) { reads++; expect(length).toBeLessThanOrEqual(16384); return store.read(position, length); },
          async write(position, bytes) { writes++; expect(bytes.length).toBeLessThanOrEqual(16384); expect(++pending).toBe(1);
            try { await Promise.resolve(); await store.write(position, bytes); } finally { pending--; } } };
      } });
      const sheets = [source.rows(0), source.rows(1)]; saved = sheets[0];
      for (let i = 299; i >= 0; i--) for (const [sheet, rows] of sheets.entries()) await rows.set(i, { index: i, sizePoints: 12 + sheet });
      await sheets[0]!.set(299, { index: 299, sizePoints: 30, hidden: true, hardSize: true });
      expect(await sheets[0]!.has(400)).toBe(false); expect(await sheets[0]!.get(400)).toBeUndefined();
      for (let pass = 0; pass < 2; pass++) for (const [sheet, rows] of sheets.entries()) {
        let expected = 299;
        for await (const row of rows.values()) {
          expect(row).toEqual(sheet === 0 && expected === 299 ? { index: 299, sizePoints: 30, hidden: true, hardSize: true } : { index: expected, sizePoints: 12 + sheet });
          Object.assign(row, { index: 999 }); expected--;
        }
        expect(expected).toBe(-1);
      }
      return { sheets: [] };
    }
  }] });
  try { await engine.readWorkbook({ kind: "range", source: { size: 0, async read() { return new Uint8Array(); } } }, { importType: "fixture" }, { signal: context.signal }); }
  finally { await engine.dispose(); }
  expect(reads).toBeGreaterThan(0); expect(writes).toBeGreaterThan(0);
  await expect(saved!.get(0)).rejects.toThrow("closed");
  await expect(saved!.values().next()).rejects.toThrow("closed");
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});


test.each(["read", "write", "cancel"].flatMap(mode => ["rows", "columns"].map(kind => ({ mode, kind }))))("cleans staged $kind after backing $mode failure", async ({ mode, kind }) => {
  const { createBiffCellSource } = await import("./biff-cell-source.js");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("row backing failure");
  let armed = mode === "write";
  const engine = createEngine({ workingFiles: { fs, directory: "/", cacheBytes: 16384 }, codecs: [{ id: "fixture", description: "fixture", extensions: [],
    async readSource(_range, ctx) {
      const source = createBiffCellSource({ ...ctx, createWorkingStorage() {
        const store = ctx.createWorkingStorage!();
        return { ...store, async read(position, length) {
          if (armed && mode === "read") throw failure;
          const bytes = await store.read(position, length);
          if (armed && mode === "cancel") controller.abort(failure);
          return bytes;
        }, async write(position, bytes) { if (armed && mode === "write") throw failure; await store.write(position, bytes); } };
      } });
      const rows = source.rows(0), columns = source.columns();
      for (let i = 0; i < 300; i++) {
        const axis = { index: i % 256, sizePoints: 12 };
        if (kind === "rows") await rows.set(i, axis); else await columns.push(axis);
      }
      armed = true;
      for await (const row of (kind === "rows" ? rows : columns).values()) expect(row.index).toBeGreaterThanOrEqual(0);
      return { sheets: [] };
    }
  }] });
  try { await expect(engine.readWorkbook({ kind: "range", source: { size: 0, async read() { return new Uint8Array(); } } }, { importType: "fixture" }, { signal: controller.signal })).rejects.toBe(failure); }
  finally { await engine.dispose(); }
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});


test("revokes axis replay, owns yielded metadata and rejects unknown sheets", async () => {
  const bytes = await createBiffWriter(8)({ sheets: [{ id: "s", name: "Data", cells: [], rows: [{ index: 3, sizePoints: 19 }], columns: [{ index: 2, sizePoints: 40 }] }] }, [], context);
  const fs = createMemoryFuseFileSystem();
  let saved: Awaited<ReturnType<typeof readBiffWorkbookSource>>;
  const engine = createEngine({ workingFiles: { fs, directory: "/", cacheBytes: 16384 }, codecs: [{ id: "fixture", description: "fixture", extensions: [], async readSource(range, ctx) {
    const source = saved = (await readBiffWorkbookSource(range, ctx))!;
    const id = source.metadata.sheets[0]!.id;
    await expect(source.axes!("missing", "rows")[Symbol.asyncIterator]().next()).rejects.toThrow("Unknown BIFF source sheet");
    for (const kind of ["rows", "columns"] as const) {
      const first = source.axes!(id, kind)[Symbol.asyncIterator]();
      const value = (await first.next()).value!;
      const expected = structuredClone(value);
      Object.assign(value, { index: 999, sizePoints: 999, style: {} });
      await first.return?.();
      const second = source.axes!(id, kind)[Symbol.asyncIterator]();
      expect((await second.next()).value).toEqual(expected);
      await second.return?.();
    }
    return source.metadata;
  } }] });
  await engine.readWorkbook({ kind: "range", source: { size: bytes.length, async read(position, length) { return bytes.subarray(position, position + length); } } }, { importType: "fixture" }, { signal: context.signal });
  for (const kind of ["rows", "columns"] as const)
    await expect(saved!.axes!(saved!.metadata.sheets[0]!.id, kind)[Symbol.asyncIterator]().next()).rejects.toThrow("closed");
  expect(await readFuseDirectory(fs, "/")).toEqual([]); await engine.dispose();
});


test("replays interleaved backed columns with duplicates beyond the index cache", async () => {
  const { createBiffCellSource } = await import("./biff-cell-source.js");
  const fs = createMemoryFuseFileSystem();
  let saved: ReturnType<ReturnType<typeof createBiffCellSource>["columns"]> | undefined;
  const engine = createEngine({ workingFiles: { fs, directory: "/", cacheBytes: 16384 }, codecs: [{ id: "fixture", description: "fixture", extensions: [], async readSource(_range, ctx) {
    const store = createBiffCellSource(ctx), columns = [store.columns(), store.columns()]; saved = columns[0];
    for (let i = 0; i < 300; i++) for (const [sheet, axes] of columns.entries()) await axes.push({ index: i % 256, sizePoints: 40 + sheet });
    for (let pass = 0; pass < 2; pass++) for (const [sheet, axes] of columns.entries()) {
      let at = 0;
      for await (const axis of axes.values()) { expect(axis).toEqual({ index: at++ % 256, sizePoints: 40 + sheet }); Object.assign(axis, { index: 999 }); }
      expect(at).toBe(300);
    }
    return { sheets: [] };
  } }] });
  await engine.readWorkbook({ kind: "range", source: { size: 0, async read() { return new Uint8Array(); } } }, { importType: "fixture" }, { signal: context.signal });
  await expect(saved!.values().next()).rejects.toThrow("closed");
  expect(await readFuseDirectory(fs, "/")).toEqual([]); await engine.dispose();
});
