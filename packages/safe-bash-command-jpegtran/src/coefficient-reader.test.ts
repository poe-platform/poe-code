// Independent test reader: canonical Huffman code strings and natural-order blocks.
// Native libjpeg recorded the digests in fixtures/coefficients.json.
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { transformJpeg } from "./jpeg.js";
import expected from "./fixtures/coefficients.json" with { type: "json" };
import halfTurns from "./fixtures/rotate-180.json" with { type: "json" };
import horizontalFlips from "./fixtures/flip-horizontal.json" with { type: "json" };
import grayscaleSampling from "./fixtures/grayscale-sampling.json" with { type: "json" };
import smallTrim from "./fixtures/small-trim.json" with { type: "json" };
import smallAxes from "./fixtures/small-axes.json" with { type: "json" };
import sequentialScans from "./fixtures/sequential-scans.json" with { type: "json" };
const zigzag: number[] = [];
for (let diagonal = 0; diagonal < 15; diagonal++) {
  const values: number[] = [];
  for (let y = Math.max(0, diagonal - 7); y <= Math.min(7, diagonal); y++) values.push(y * 8 + diagonal - y);
  zigzag.push(...(diagonal % 2 ? values : values.reverse()));
}
function read(bytes: Uint8Array) {
  let p = 2, width = 0, height = 0, maxH = 0, maxV = 0;
  const word = () => bytes[p++]! * 256 + bytes[p++]!;
  const tables = new Map<number, Map<string, number>>();
  const quant: {id: number; values: number[]}[] = [];
  const components: { id: number; h: number; v: number; q: number; cols: number; rows: number; coefficients: number[]; dc: number; ac: number; pred: number }[] = [];
  while (true) {
    assert.equal(bytes[p++], 255); const marker = bytes[p++]!, length = word(), end = p + length - 2;
    if (marker === 0xdb) while (p < end) {
      const info = bytes[p++]!, values = new Array<number>(64);
      for (let k = 0; k < 64; k++) values[zigzag[k]!] = info >>> 4 ? word() : bytes[p++]!;
      quant.push({id: info & 15, values});
    }
    if (marker === 0xc4) while (p < end) {
      const id = bytes[p++]!, counts = bytes.slice(p, p + 16); p += 16;
      const table = new Map<string, number>(); let code = 0;
      for (let size = 1; size <= 16; size++) {
        for (let n = 0; n < counts[size - 1]!; n++) table.set((code++).toString(2).padStart(size, "0"), bytes[p++]!);
        code *= 2;
      }
      tables.set(id, table);
    }
    if (marker === 0xc0) {
      p++; height = word(); width = word(); const n = bytes[p++]!;
      for (let i = 0; i < n; i++) {
        const id = bytes[p++]!, sampling = bytes[p++]!, q = bytes[p++]!, h = sampling >>> 4, v = sampling & 15;
        maxH = Math.max(maxH, h); maxV = Math.max(maxV, v);
        components.push({id,h,v,q,cols:0,rows:0,coefficients:[],dc:0,ac:0,pred:0});
      }
    }
    if (marker === 0xda) {
      const n = bytes[p++]!;
      for (let i = 0; i < n; i++) { const id = bytes[p++]!, selector = bytes[p++]!, c = components.find(c => c.id === id)!; c.dc = selector >>> 4; c.ac = 16 + (selector & 15); }
      p = end; break;
    }
    p = end;
  }
  let bits = "";
  const bit = () => {
    if (!bits.length) { const b = bytes[p++]!; if (b === 255) assert.equal(bytes[p++], 0); bits = b.toString(2).padStart(8,"0"); }
    const value = bits[0]!; bits = bits.slice(1); return value;
  };
  const symbol = (id: number) => { let code = ""; for (let i = 0; i < 16; i++) { code += bit(); const s = tables.get(id)!.get(code); if (s !== undefined) return s; } throw new Error("Invalid Huffman code"); };
  const value = (size: number) => { if (!size) return 0; let value = ""; for (let i = 0; i < size; i++) value += bit(); const n = parseInt(value, 2); return value[0] === "0" ? n - (1 << size) + 1 : n; };
  for (const c of components) { c.cols = Math.ceil(width * c.h / maxH / 8); c.rows = Math.ceil(height * c.v / maxV / 8); c.coefficients = new Array(c.cols * c.rows * 64).fill(0); }
  for (let my = 0; my < Math.ceil(height / maxV / 8); my++) for (let mx = 0; mx < Math.ceil(width / maxH / 8); mx++) {
    for (const c of components) for (let y = 0; y < c.v; y++) for (let x = 0; x < c.h; x++) {
      const block = new Array<number>(64).fill(0); c.pred += value(symbol(c.dc)); block[0] = c.pred;
      for (let k = 1; k < 64;) { const s = symbol(c.ac); if (!s) break; if (s === 240) k += 16; else { k += s >>> 4; block[zigzag[k++]!] = value(s & 15); } }
      const bx = mx * c.h + x, by = my * c.v + y;
      if (bx < c.cols && by < c.rows) for (let k = 0; k < 64; k++) c.coefficients[(by * c.cols + bx) * 64 + k] = block[k]!;
    }
  }
  return {width, height, quant, components: components.map(({id,h,v,q,cols,rows,coefficients}) => ({id,h,v,q,cols,rows,sha256: createHash("sha256").update(JSON.stringify(coefficients)).digest("hex")}))};
}
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.jpg`, import.meta.url));
const limits = { maxInputBytes: 32 * 1024 * 1024, maxOutputBytes: 64 * 1024 * 1024, maxCoefficientBytes: 64 * 1024 * 1024, maxBlocks: 524288 };
test("small axes retain native dimensions, coefficients, sampling and DQT for every transform", async () => {
  for (const entry of smallAxes) for (const transform of ["90", "180", "horizontal"] as const) {
    for (const copy of ["all", "none"] as const) {
      const output = await transformJpeg(Buffer.from(entry.input, "base64"), transform, false, copy, limits, new AbortController().signal);
      assert.deepEqual(read(output), read(Buffer.from(entry.outputs[transform][copy], "base64")), `${entry.name} ${transform} ${copy}`);
    }
  }
});
test("baseline component scans match native rotation coefficients, sampling and DQT", async () => {
  for (const entry of sequentialScans) {
    const output = await transformJpeg(Buffer.from(entry.input, "base64"), "90", entry.perfect, "all", limits, new AbortController().signal);
    assert.deepEqual(read(output), read(Buffer.from(entry.reference, "base64")), entry.name);
  }
});
test("grayscale sampling factors normalize to native coefficients, dimensions and DQT", async () => {
  for (const entry of grayscaleSampling) {
    for (let h = 1; h <= 4; h++) for (let v = 1; v <= 4; v++) {
      const input = Buffer.from(entry.input, "base64");
      const frame = input.findIndex((byte, i) => byte === 255 && [0xc0, 0xc2].includes(input[i + 1]!));
      input[frame + 11] = h << 4 | v;
      const blocks = Math.ceil(entry.expected.width / 8) * Math.ceil(entry.expected.height / 8);
      const output = await transformJpeg(input, "90", true, "all", {
        ...limits, maxBlocks: blocks, maxCoefficientBytes: blocks * 128,
      }, new AbortController().signal);
      assert.deepEqual(read(output), entry.expected, `${entry.name} ${h}x${v}`);
    }
  }
});
test("90-degree trim retains small images and matches native coefficients and dimensions", async () => {
  for (const entry of smallTrim) {
    const input = Buffer.from(entry.input, "base64");
    const output = await transformJpeg(input, "90", false, "all", limits, new AbortController().signal);
    assert.deepEqual(read(output), entry.expected, entry.name);
    if (!entry.perfect) {
      await assert.rejects(transformJpeg(input, "90", true, "all", limits, new AbortController().signal), /incomplete bottom MCU edge/);
    }
  }
});
test("horizontal coefficients, dimensions, sampling and DQT match native jpegtran", async () => {
  for (const entry of horizontalFlips) {
    const input = Buffer.from(entry.input, "base64");
    const output = await transformJpeg(input, "horizontal", entry.perfect, "all", limits, new AbortController().signal);
    assert.deepEqual(read(output), entry.expected, entry.name);
    if (!entry.perfect) {
      await assert.rejects(transformJpeg(input, "horizontal", true, "all", limits, new AbortController().signal), /incomplete right MCU edge/);
    }
  }
});
test("all coefficients, sampling and transposed DQT match independent native records", async () => {
  for (const [source, reference, record, perfect] of [
    ["partial-mcu-oriented", "partial-mcu-rotated-reference", expected.partial, false],
    ["complete-mcu", "complete-mcu-reference", expected.complete, true],
  ] as const) {
    assert.deepEqual(read(fixture(reference)), record);
    for (const copy of ["all", "none"] as const) {
      const output = await transformJpeg(fixture(source), "90", perfect, copy, limits, new AbortController().signal);
      assert.deepEqual(read(output), record);
    }
  }
  assert.notDeepEqual(read(fixture("partial-mcu-lossy-control")), expected.partial);
});

test("180-degree coefficients, dimensions, sampling and unchanged DQT match native jpegtran", async () => {
  for (const entry of halfTurns) {
    const input = entry.input ? Buffer.from(entry.input, "base64") : fixture(entry.source!);
    const output = await transformJpeg(input, "180", entry.perfect, "all", limits, new AbortController().signal);
    assert.deepEqual(read(output), entry.expected, entry.source ?? entry.name);
  }
});
test("180-degree perfect rejects a partial right edge even with a complete bottom edge", async () => {
  const entry = halfTurns.find(entry => entry.name === "right-edge")!;
  await assert.rejects(transformJpeg(Buffer.from(entry.input!, "base64"), "180", true, "all", limits, new AbortController().signal), /incomplete right MCU edge/);
});

test("progressive scans and restarts match native coefficients, sampling and transposed DQT", async () => {
  for (const [source, reference, perfect] of [
    ["progressive", "progressive-reference", true],
    ["progressive-restart", "progressive-reference", true],
    ["progressive-gray", "progressive-gray-reference", true],
    ["progressive-422", "progressive-422-reference", true],
    ["progressive-partial", "progressive-partial-reference", false],
  ] as const) {
    const output = await transformJpeg(fixture(source), "90", perfect, "all", limits, new AbortController().signal);
    assert.deepEqual(read(output), read(fixture(reference)), source);
  }
});
test("copy none matches native coefficients and quantization for RGB and CMYK", async () => {
  for (const name of ["copy-none", "copy-none-cmyk"]) {
    const output = await transformJpeg(fixture(name), "90", true, "none", limits, new AbortController().signal);
    assert.deepEqual(read(output), read(fixture(`${name}-reference`)), name);
  }
});
