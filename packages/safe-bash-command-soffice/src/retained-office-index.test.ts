import assert from "node:assert/strict";
import {it} from "node:test";
import {IntegerTable, PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory} from "@poe-code/safe-fs/core";
import {RetainedOfficeBlocks} from "./retained-office-blocks.js";

function fixture(memoryBudget?: {reserve(bytes: number): () => void}) {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal: controller.signal, ...(memoryBudget ? {memoryBudget} : {})}, 1);
  const blocks = new RetainedOfficeBlocks(storage, controller.signal);
  return {fs, controller, storage, blocks};
}

it("stores append-only cells and rows in compact pages with interleaved payloads", async () => {
  const {fs, storage, blocks} = fixture();
  try {
    const start = storage.allocate(0);
    for (let record = 0; record < 4097; record++) {
      await storage.append(Uint8Array.of(record % 256));
      for (let slot = 0; slot < 6; slot++) await blocks["cells"].set(BigInt(record * 8 + slot), BigInt(record + slot));
      if (record % 2) await blocks["cells"].set(BigInt(record * 8 + 7), 0n);
      for (let slot = 0; slot < 4; slot++) await blocks["rows"].set(BigInt(record * 4 + slot), BigInt(record + slot));
    }
    assert.ok(storage.allocate(0) - start < 4097 * 97 + 32768, "row/cell indexes should store only their packed payload and page offsets");
    for (let record = 4096; record >= 0; record--) {
      const values = await Promise.all(Array.from({length: 8}, (_, slot) => blocks["cells"].get(BigInt(record * 8 + slot))));
      assert.deepEqual(values, [...[0, 1, 2, 3, 4, 5].map(slot => BigInt(record + slot)), undefined, record % 2 ? 0n : undefined]);
      for (let slot = 0; slot < 4; slot++) assert.equal(await blocks["rows"].get(BigInt(record * 4 + slot)), BigInt(record + slot));
    }
    for (let pass = 0; pass < 4; pass++) assert.deepEqual(await Promise.all([0, 2048, 4096, 8192, 16384, 32768].reverse().map(key => blocks["cells"].get(BigInt(key)))), [4096n, 2048n, 1024n, 512n, 256n, 0n]);
  } finally { await storage.close(); }
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => entry.name), []);
  await assert.rejects(blocks["cells"].get(0n));
});

it("validates increasing 64-bit keys and values without losing partial pages or holes", async () => {
  const {storage, blocks} = fixture(), index = blocks["cells"];
  try {
    assert.equal(await index.get(0n), undefined);
    for (const key of [-1n, 1n << 64n]) await assert.rejects(index.set(key, 0n), RangeError);
    for (const value of [-1n, (1n << 64n) - 1n]) await assert.rejects(index.set(0n, value), RangeError);
    await index.set(0n, 0n);
    await index.set(2047n, (1n << 64n) - 2n);
    await assert.rejects(index.set(2047n, 1n), RangeError);
    await assert.rejects(index.set(1n, 1n), RangeError);
    await index.set(6145n, 7n);
    await index.set((1n << 64n) - 1n, 9n);
    assert.equal(await index.get(0n), 0n);
    assert.equal(await index.get(2047n), (1n << 64n) - 2n);
    assert.equal(await index.get(2048n), undefined);
    assert.equal(await index.get(6144n), undefined);
    assert.equal(await index.get(6145n), 7n);
    assert.equal(await index.get((1n << 64n) - 1n), 9n);
    for (const key of [-1n, 1n << 64n]) await assert.rejects(index.get(key), RangeError);
  } finally { await storage.close(); }
});

for (const shifted of [false, true]) it(`checks stored page length and byte offsets (${shifted ? "offset" : "short"})`, async t => {
  const {storage, blocks} = fixture(), index = blocks["cells"];
  try {
    await index.set(0n, 123n); await index.set(2048n, 456n);
    const read = storage.read.bind(storage);
    t.mock.method(storage, "read", async (position: number, size: number) => {
      const bytes = await read(position, size);
      if (size !== 16384) return bytes;
      if (!shifted) return bytes.subarray(1);
      const buffer = new Uint8Array(size + 3); buffer.set(bytes, 3); return buffer.subarray(3);
    });
    if (shifted) assert.equal(await index.get(0n), 123n);
    else await assert.rejects(index.get(0n), /Truncated/);
  } finally { await storage.close(); }
});

it("observes cancellation for resident and spilled pages and releases backing storage", async () => {
  const {fs, storage, blocks, controller} = fixture(), index = blocks["cells"], reason = new Error("cancelled index");
  await index.set(0n, 1n); await index.set(2048n, 2n);
  controller.abort(reason);
  for (const key of [0n, 2048n, 4096n]) await assert.rejects(index.get(key), error => error === reason);
  await assert.rejects(index.set(2049n, 3n), error => error === reason);
  await storage.close(); await storage.close();
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => entry.name), []);
});

for (const limit of [12415, 12416, 24831, 24832, 65536, 1048576]) it(`preserves integer-table admission and release at ${limit} bytes`, async () => {
  let live = 0;
  const {storage, blocks} = fixture({reserve(bytes) {
    if (live + bytes > limit) throw new Error("memory limit");
    live += bytes;
    return () => { live -= bytes; };
  }});
  try {
    assert.ok(blocks["cells"] instanceof IntegerTable); assert.ok(blocks["rows"] instanceof IntegerTable);
    if (limit < 12416) await assert.rejects(blocks["cells"].set(0n, 1n), /memory limit/);
    else {
      await blocks["cells"].set(0n, 1n); assert.equal(live, 12416);
      if (limit < 24832) await assert.rejects(blocks["rows"].set(0n, 2n), /memory limit/);
      else {
        await blocks["rows"].set(0n, 2n); assert.equal(live, 24832);
        assert.equal(await blocks["cells"].get(0n), 1n); assert.equal(await blocks["rows"].get(0n), 2n);
        if (limit >= 65536) {
          await blocks["cells"].set(2048n, 3n); await blocks["rows"].set(2048n, 4n);
          assert.equal(await blocks["cells"].get(0n), 1n); assert.equal(await blocks["rows"].get(0n), 2n);
        }
      }
    }
  } finally { await storage.close(); }
  assert.equal(live, 0);
});

it("preserves table metadata and absent fields across 256-cell and 512-row boundaries", async () => {
  const {storage, blocks} = fixture();
  try {
    blocks.beginTable();
    for (let row = 0; row < 513; row++) {
      const columns = row === 256 ? 257 : 1;
      for (let column = 0; column < columns; column++) {
        const bytes = new TextEncoder().encode(column % 2 ? "" : `${row}:${column}`);
        const position = await storage.append(bytes);
        await blocks.cell({position, size: bytes.length}, column % 3 === 1, column % 3 === 0,
          row % 2 ? "000000" : undefined, column % 2 ? "btLr" : undefined);
      }
      await blocks.endRow(columns, row === 0, row % 2 ? 0 : undefined);
    }
    await blocks.endTable();
    const table = await blocks.table(blocks.snapshot(), 0);
    assert.ok(table); assert.equal(table.headerRows, 1); assert.equal(table.rows, 513); assert.equal(table.columns, 257);
    for (const row of [512, 256, 511, 0, 255]) {
      assert.equal(await table.cells(row), row === 256 ? 257 : 1);
      assert.equal(await table.exactRowHeight?.(row), row % 2 ? 0 : undefined);
      for (const column of row === 256 ? [256, 255, 0] : [0]) {
        assert.equal(await table.fill?.(row, column), row % 2 ? "000000" : undefined);
        assert.equal(await table.direction?.(row, column), column % 2 ? "btLr" : undefined);
        assert.equal(await table.isNumeric?.(row, column), column % 3 === 1);
        assert.equal(await table.isText?.(row, column), column % 3 === 0);
        let text = "";
        for await (const bytes of table.streamCell(row, column)) text += new TextDecoder().decode(bytes);
        assert.equal(text, column % 2 ? "" : `${row}:${column}`);
      }
    }
  } finally { await storage.close(); }
});

it("rejects a page read cancelled while storage is returning it", async t => {
  const {storage, blocks, controller} = fixture(), index = blocks["cells"], reason = new Error("cancelled read");
  try {
    await index.set(0n, 1n); await index.set(2048n, 2n);
    const read = storage.read.bind(storage);
    t.mock.method(storage, "read", async (position: number, size: number) => {
      const bytes = await read(position, size);
      if (size === 16384) controller.abort(reason);
      return bytes;
    });
    await assert.rejects(index.get(0n), error => error === reason);
  } finally { await storage.close(); }
});
