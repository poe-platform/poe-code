import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {odtSoftEdgeRadius, retainSoftEdgePicture, softenPictureMask, softEdgeGeometry} from "./odt-picture-soft-edge.js";

it("parses soft-edge lengths and rejects malformed or negative radii", () => {
  assert.equal(odtSoftEdgeRadius(undefined), undefined);
  assert.equal(odtSoftEdgeRadius("0pt"), 0);
  assert.equal(odtSoftEdgeRadius("2.54cm"), 25.4);
  for (const value of ["-1pt", "NaNpt", "2", "1e6pt"]) assert.throws(() => odtSoftEdgeRadius(value));
});

it("erodes transparent holes and caps large pictures and radii", () => {
  const source = new Uint8Array(21 * 21).fill(255);
  source[10 * 21 + 10] = 0;
  const mask = softenPictureMask(source, 21, 21, 2);
  assert.equal(mask[10 * 21 + 10], 0);
  assert.ok(mask[10 * 21 + 12]! < 255);
  assert.equal(mask[5 * 21 + 5], 255);
  assert.ok(softenPictureMask(source, 21, 21, 1e20).every(value => value === 0));
  for (const [width, height] of [[72000, 36000], [72000, 1], [1, 72000]]) {
    const size = softEdgeGeometry(width!, height!, 1e20);
    assert.ok(size.width <= 4096 && size.height <= 4096 && size.width * size.height <= 251000);
  }
});

for (const failureMode of ["none", "read", "write", "allocate", "cancel"] as const) it(`keeps soft-edge raster IO bounded (${failureMode})`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), signal = controller.signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal});
  const source = Uint8Array.of(225, 35, 45, 128), position = await storage.append(source), failure = new Error("soft-edge backing failure");
  let triggered = false;
  const backing = new Proxy(storage, {get(target, key) {
    if (key === "read") return async (offset: number, length: number) => {
      assert.ok(length <= 16384);
      if (failureMode === "read") {triggered = true; throw failure;}
      return target.read(offset, length);
    };
    if (key === "write") return async (offset: number, bytes: Uint8Array) => {
      assert.ok(bytes.length <= 16384);
      if (failureMode === "write") {triggered = true; throw failure;}
      if (failureMode === "cancel") {triggered = true; controller.abort(failure);}
      return target.write(offset, bytes);
    };
    if (key === "allocate" && failureMode === "allocate") return () => {triggered = true; throw failure;};
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  try {
    const work = retainSoftEdgePicture({position, width: 1, height: 1, depth: "uchar", space: "srgb", channels: 4, hasAlpha: true, format: "png", density: 72}, backing, {width: 12, height: 12}, 0.35, signal);
    if (failureMode !== "none") {
      await assert.rejects(work, error => error === failure);
      assert.ok(triggered);
    } else {
      const image = await work;
      assert.deepEqual([image.width, image.height], [50, 50]);
      const bytes = await storage.read(image.position, image.width * image.height * 4);
      assert.deepEqual([...bytes.slice((25 * 50 + 25) * 4, (25 * 50 + 25) * 4 + 4)], [225, 35, 45, 128]);
      assert.ok(bytes[3]! < 128);
      assert.deepEqual(await storage.read(position, source.length), source);
    }
  } finally {await storage.close(); await fs.destroy();}
});
