import { describe, expect, it } from "vitest";
import { readImageMetadata } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { runSipsCli } from "./index.js";
import { writeProperties, writePropertiesStream } from "./properties.js";

// An 8×8 JFIF 1.02 JPEG with independent 100×200 dpi axes.
const jpeg = Uint8Array.from(Buffer.from(
  "ffd8ffe000104a46494600010201006400c80000ffdb00430006040506050406060506070706080a100a0a09090a140e0f0c1017141818171416161a1d251f1a1b231c1616202c20232627292a29191f2d302d283025282928ffdb0043010707070a080a130a0a13281a161a2828282828282828282828282828282828282828282828282828282828282828282828282828282828282828282828282828ffc00011080008000803012200021101031101ffc4001500010100000000000000000000000000000005ffc4001c1000020203010100000000000000000000020300010411131222ffc40014010100000000000000000000000000000004ffc40014110100000000000000000000000000000000ffda000c03010002110311003f009bcd7c568b572c76ed8b40ac2eb5415b25ac4a96c2055d0fbc6303f6dbf8dc444688ffd9", "hex"));
const extension = Uint8Array.of(255, 224, 0, 13, 74, 70, 88, 88, 0, 19, 1, 1, 255, 0, 0);

function segments(bytes: Uint8Array) {
  const records: { marker: number; bytes: Uint8Array }[] = [];
  let position = 2;
  while (bytes[position + 1] !== 218) {
    const length = bytes[position + 2]! * 256 + bytes[position + 3]!;
    records.push({ marker: bytes[position + 1]!, bytes: bytes.subarray(position, position + length + 2) });
    position += length + 2;
  }
  return { records, scan: bytes.subarray(position) };
}

describe.each(["buffered", "retained"] as const)("JFIF metadata order (%s)", route => {
  it.each([1, 2])("preserves JFIF and extensions through repeated axis edits (unit=%i)", async unit => {
    for (const extensions of [new Uint8Array(), new Uint8Array([...extension, ...extension])]) {
      const input = new Uint8Array([...jpeg.subarray(0, 20), ...extensions, ...jpeg.subarray(20)]);
      input[13] = unit;
      const original = input.slice(), files = new Map([["/sample.jpg", input]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/sample.jpg", input);
      const source = route === "buffered" ? files : { filesystem: fs, cwd: "/" };
      const steps = [
        { args: ["-s", "dpiWidth", "300"], x: 300, y: unit === 1 ? 200 : 508 },
        { args: ["-s", "dpiHeight", "150.5"], x: 300, y: 150.5 },
        { args: ["-d", "dpiWidth"], x: 72, y: 150.5 },
        { args: ["-d", "dpiHeight"], x: 72, y: 72 },
        { args: ["-s", "description", "Photo"], x: 72, y: 72 }
      ];
      for (const { args, x, y } of steps) {
        expect(await runSipsCli([...args, "/sample.jpg"], source)).toMatchObject({ exitCode: 0, stderr: "" });
        const output = route === "buffered" ? files.get("/sample.jpg")! : await readFuseFile(fs, "/sample.jpg");
        expect(output.subarray(0, 13)).toEqual(original.subarray(0, 13));
        expect(output.subarray(18, 20 + extensions.length)).toEqual(original.subarray(18, 20 + extensions.length));
        expect(output.subarray(13, 18)).toEqual(Uint8Array.of(1, Math.round(x) >> 8, Math.round(x) & 255, Math.round(y) >> 8, Math.round(y) & 255));
        const { records, scan } = segments(output);
        const exifIndex = extensions.length ? 3 : 1;
        expect(records[exifIndex]!.marker).toBe(225);
        expect(records.filter(record => record.marker === 225 && new TextDecoder().decode(record.bytes.subarray(4, 10)) === "Exif\0\0")).toHaveLength(1);
        expect(records.slice(exifIndex + 1)).toEqual(segments(jpeg).records.slice(1));
        expect(scan).toEqual(segments(jpeg).scan);
        expect(readImageMetadata(output).resolution).toEqual({ x, y, unit: "inch" });
        expect((await runSipsCli(["-g", "dpiWidth", "-g", "dpiHeight", "/sample.jpg"], source)).stdout)
          .toBe(`/sample.jpg\n  dpiWidth: ${x.toFixed(3)}\n  dpiHeight: ${y.toFixed(3)}\n`);
      }
      expect(input).toEqual(original);
    }
  });
});

it.each([false, true])("keeps Exif first for a non-JFIF JPEG (unknown APP0=%s)", unknown => {
  const input = unknown ? jpeg.slice() : new Uint8Array([...jpeg.subarray(0, 2), ...jpeg.subarray(20)]);
  if (unknown) input[6] = 88;
  const output = writeProperties(input, "jpeg", new Map([["dpiWidth", "300"]]), readImageMetadata(input));
  expect(segments(output).records[0]!.marker).toBe(225);
  expect(segments(output).records.slice(1)).toEqual(segments(input).records);
  expect(segments(output).scan).toEqual(segments(input).scan);
});

it("skips large JFXX payloads while planning bounded streaming metadata edits", async () => {
  const largeExtension = new Uint8Array(60000);
  largeExtension.set(extension);
  new DataView(largeExtension.buffer).setUint16(2, largeExtension.length - 2);
  const input = new Uint8Array([...jpeg.subarray(0, 20), ...largeExtension, ...jpeg.subarray(20)]);
  const reads: { start: number; length: number }[] = [];
  const stream = writePropertiesStream({ size: input.length, async read(start, length) {
    expect(length).toBeLessThanOrEqual(16384);
    reads.push({ start, length });
    return input.slice(start, start + length);
  } }, "jpeg", new Map([["dpiWidth", "300"]]), readImageMetadata(input), new AbortController().signal);
  const first = await stream.next();
  expect(first.done).toBe(false);
  expect(reads.filter(({ start }) => start >= 20 && start < 60020).every(({ length }) => length <= 6)).toBe(true);
  const chunks = [first.value!];
  for await (const chunk of stream) chunks.push(chunk);
  const output = new Uint8Array(Buffer.concat(chunks));
  expect(output.subarray(20, 60020)).toEqual(largeExtension);
  expect(segments(output).scan).toEqual(segments(jpeg).scan);
});
