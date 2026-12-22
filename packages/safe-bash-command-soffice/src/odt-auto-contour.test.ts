import assert from "node:assert/strict";
import {it} from "node:test";
import {encodePng} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {odtAutoContour} from "./odt-auto-contour.js";

it("scans across storage chunks, retains faint alpha and bridges transparent interiors", async t => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const width = 8193, height = 5, data = new Uint8Array(width * height * 4);
  for (let y = 1; y < height - 1; y++) {
    data[(y * width + 4094) * 4 + 3] = 1;
    data[(y * width + 8191) * 4 + 3] = 128;
  }
  const input = encodePng({width, height, data});
  try {
    const position = await storage.append(input), read = storage.read.bind(storage), write = storage.write.bind(storage);
    let reads = 0;
    t.mock.method(storage, "read", async (offset: number, length: number) => {assert.ok(length <= 16384); reads++; return read(offset, length);});
    t.mock.method(storage, "write", async (offset: number, bytes: Uint8Array) => {assert.ok(bytes.length <= 16384); return write(offset, bytes);});
    assert.deepEqual(await odtAutoContour({position, size: input.length}, storage, signal), [
      {x: 4094, y: 1}, {x: 4094, y: 2}, {x: 4094, y: 3},
      {x: 8191, y: 3}, {x: 8191, y: 2}, {x: 8191, y: 1}, {x: 4094, y: 1}
    ]);
    assert.ok(reads > 10);
    assert.deepEqual(await read(position, input.length), input);
  } finally {await storage.close(); await fs.destroy();}
});

it("retains every interior row of a tall RGBA image", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const data = new Uint8Array(5 * 300 * 4).fill(255);
  data[3] = 254; // Retain the alpha channel without changing interior rows.
  const input = encodePng({width: 5, height: 300, data});
  try {
    const position = await storage.append(input);
    const points = await odtAutoContour({position, size: input.length}, storage, signal);
    assert.equal(points.length, 597);
    assert.deepEqual(points[0], {x: 1, y: 1});
    assert.deepEqual(points[297], {x: 1, y: 298});
    assert.deepEqual(points[298], {x: 3, y: 298});
    assert.deepEqual(points.at(-1), points[0]);
  } finally {await storage.close(); await fs.destroy();}
});

for (const operation of ["read", "write", "allocate", "cancel"] as const) it(`propagates contour ${operation} failure and preserves media`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal: new AbortController().signal}, 1);
  const input = encodePng({width: 5, height: 5, data: new Uint8Array(100).fill(255)}), failure = new Error(operation);
  try {
    const position = await storage.append(input), read = storage.read.bind(storage);
    if (operation === "cancel") t.mock.method(storage, "read", async (offset: number, length: number) => {
      const bytes = await read(offset, length); controller.abort(failure); return bytes;
    });
    else t.mock.method(storage, operation, () => {throw failure;});
    await assert.rejects(odtAutoContour({position, size: input.length}, storage, controller.signal), error => error === failure);
    assert.deepEqual(await read(position, input.length), input);
  } finally {await storage.close(); await fs.destroy();}
});
