import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {openRetainedXml} from "@poe-code/office-xml";
import {toByteSource} from "safe-bash-contracts";
import {OfficeXml} from "./retained-office-xml.js";
import {retainDocxCell} from "./retained-docx-cell.js";

for (const failure of ["none", "allocation", "cancel"] as const)
it(`retains nested row boundaries with bounded storage and ${failure}`, async context => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal: controller.signal}, 1);
  const source = '<w:tc xmlns:w="urn:word"><w:tbl>' + '<w:tr><w:tc><w:p/></w:tc><w:tc><w:p/><w:p/></w:tc></w:tr>'.repeat(120) + '</w:tbl></w:tc>';
  const xml = await openRetainedXml(toByteSource(source), {signal: controller.signal, workingStorage: {fs, directory: "/"}});
  try {
    const indexed = new OfficeXml(xml, storage, controller.signal); await indexed.retain();
    const cell = (await indexed.elements(0, indexed.count, ["tc"]).next()).value!;
    const allocate = storage.allocate.bind(storage), read = storage.read.bind(storage), write = storage.write.bind(storage);
    let allocated = 0, maximumRead = 0, maximumWrite = 0, paragraphs = 0;
    const reason = new Error("stop nested allocation");
    context.mock.method(storage, "allocate", (length: number) => {
      allocated += length;
      if (failure === "allocation" && allocated > 16_384) throw reason;
      return allocate(length);
    });
    context.mock.method(storage, "read", async (position: number, length: number) => {maximumRead = Math.max(maximumRead, length); return read(position, length);});
    context.mock.method(storage, "write", async (position: number, bytes: Uint8Array) => {maximumWrite = Math.max(maximumWrite, bytes.length); await write(position, bytes);});
    const retain = () => retainDocxCell(indexed, cell, storage, controller.signal, {top: 0, bottom: 0, left: 6, right: 6}, undefined, async () => {
      if (++paragraphs === 3 && failure === "cancel") controller.abort(reason);
      return {position: 0, size: 0};
    });
    if (failure !== "none") await assert.rejects(retain(), error => error === reason);
    else {
      const retained = (await retain())!;
      assert.equal(paragraphs, 360);
      // Empty paragraph text still retains every row/cell boundary. Structural
      // bytes pass through physical allocation and the bounded span copier.
      assert.ok(retained.size > 16_384);
      assert.ok(allocated >= retained.size * 2);
      assert.ok(maximumRead <= 16_384); assert.ok(maximumWrite <= 16_384);
      let real = 0, rows = 0, cells = 0, ends = 0;
      for (let offset = 0; offset < retained.size; offset += 96) {
        const bytes = await storage.read(retained.position + offset, 96), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
        const length = view.getFloat64(24);
        if (length >= 0) real++;
        else if (length === -1) rows++;
        else if (length === -2) cells++;
        else ends++;
      }
      assert.deepEqual({real, rows, cells, ends}, {real: 360, rows: 120, cells: 240, ends: 360});
    }
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});
