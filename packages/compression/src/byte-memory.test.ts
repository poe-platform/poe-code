import {deflateRawSync, gzipSync} from "node:zlib";
import {expect, it} from "vitest";
import {createByteCodec, transformBytes} from "./bytes.js";

for (const format of ["raw", "gzip"] as const) {
  it(`admits ${format} decoder storage before decoding and releases after return`, () => {
    const plain = new Uint8Array(5000).fill(65);
    const input = format === "raw" ? deflateRawSync(plain) : gzipSync(plain);
    let live = 0;
    let maximum = 8;
    const memoryBudget = {reserve(bytes: number) {
      if (bytes > maximum - live) throw new Error("memory limit");
      live += bytes;
      return () => { live -= bytes; };
    }};
    expect(() => createByteCodec({direction: "decode", format, memoryBudget})).toThrow("memory limit");
    expect(live).toBe(0);
    maximum = 256 * 1024;
    const codec = createByteCodec({direction: "decode", format, chunkSize: 128, memoryBudget});
    const native = live;
    expect(native).toBeGreaterThan(0);
    const iterator = codec.push(input, true);
    expect(iterator.next().value).toEqual(plain.slice(0, 128));
    expect(live).toBe(native + 128);
    iterator.return(undefined);
    expect(live).toBe(0);
    const complete = createByteCodec({direction: "decode", format, chunkSize: 128, memoryBudget});
    const result: number[] = [];
    try { for (const chunk of complete.push(input, true)) result.push(...chunk); }
    finally { complete.close(); }
    expect(Uint8Array.from(result)).toEqual(plain);
    expect(live).toBe(0);
  });
}

it("releases decoder storage when output admission fails", () => {
  let live = 0;
  const failure = new Error("output admission");
  const memoryBudget = {reserve(bytes: number) {
    if (live) throw failure;
    live += bytes;
    return () => { live -= bytes; };
  }};
  const codec = createByteCodec({direction: "decode", format: "raw", memoryBudget});
  expect(() => codec.push(deflateRawSync("payload"), true).next()).toThrow(failure);
  expect(live).toBe(0);
});

it("charges retained backing buffers before collecting a buffered result", () => {
  let live = 0;
  const failure = new Error("retained admission");
  let reservations = 0;
  const memoryBudget = {reserve(bytes: number) {
    if (++reservations === 3) throw failure;
    live += bytes;
    return () => { live -= bytes; };
  }};
  expect(() => transformBytes(deflateRawSync("payload"), {
    direction: "decode", format: "raw", chunkSize: 128, memoryBudget,
  })).toThrow(failure);
  expect(live).toBe(0);
});
