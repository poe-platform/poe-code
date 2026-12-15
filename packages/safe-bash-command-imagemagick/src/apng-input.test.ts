import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { deflateSync } from "node:zlib";
import { onTestFinished, expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { withIdentifyFiles } from "./identify-file.js";
import { makeChunk, PNG_SIGNATURE } from "../tests/png-chunk.js";

import { createMagickCommand, runMagickCli, runMagickCliSync, runConvertCli, runConvertCliSync, runIdentifyCli } from "./index.js";

async function animation(partial = false, defaultImage = false, disposal = 2, highDepth = false) {
  const chunks: Uint8Array[] = [PNG_SIGNATURE];
  let sequence = 0;
  for (const [index, background] of ["red", "lime", "blue"].entries()) {
    let png = await sharp({ create: { width: partial && index > 0 ? 8 : 16, height: 16, channels: 4, background } }).png().toBuffer();
    if (highDepth) {
      const width = partial && index > 0 ? 8 : 16;
      const header = Buffer.alloc(13);
      header.writeUInt32BE(width); header.writeUInt32BE(16, 4); header[8] = 16; header[9] = 6;
      const raw = Buffer.alloc((width * 8 + 1) * 16);
      for (let y = 0; y < 16; y++) for (let x = 0; x < width; x++) {
        const offset = y * (width * 8 + 1) + 1 + x * 8;
        raw.writeUInt16BE(65535, offset + index * 2); raw.writeUInt16BE(32768, offset + 6);
      }
      png = Buffer.concat([PNG_SIGNATURE, makeChunk("IHDR", header), makeChunk("IDAT", deflateSync(raw)), makeChunk("IEND", new Uint8Array())]);
    }
    if (index === 0) {
      chunks.push(png.slice(8, 33));
      const control = new Uint8Array(8), view = new DataView(control.buffer);
      view.setUint32(0, 3); view.setUint32(4, 2);
      chunks.push(makeChunk("acTL", control));
      if (defaultImage) chunks.push(png.slice(33, -12));
    }
    const control = new Uint8Array(26), view = new DataView(control.buffer);
    view.setUint32(0, sequence++); view.setUint32(4, partial && index > 0 ? 8 : 16); view.setUint32(8, 16);
    if (partial && index === 1) control[24] = disposal;
    if (partial && index === 2) view.setUint32(12, 8);
    view.setUint16(20, index === 1 ? 400 : 200); view.setUint16(22, 1000);
    chunks.push(makeChunk("fcTL", control));
    for (let pos = 8; pos < png.length;) {
      const length = new DataView(png.buffer, png.byteOffset + pos).getUint32(0);
      if (String.fromCharCode(...png.subarray(pos + 4, pos + 8)) === "IDAT") {
        const data = png.slice(pos + 8, pos + 8 + length);
        if (index === 0 && !defaultImage) chunks.push(makeChunk("IDAT", data));
        else {
          const payload = new Uint8Array(length + 4);
          new DataView(payload.buffer).setUint32(0, sequence++); payload.set(data, 4);
          chunks.push(makeChunk("fdAT", payload));
        }
      }
      pos += length + 12;
    }
  }
  chunks.push(makeChunk("IEND", new Uint8Array()));
  return Buffer.concat(chunks);
}

for (const retained of [false, true]) {
  it(`decodes explicit APNG frames and delays (retained=${retained})`, async () => {
    const bytes = await animation(), files = new Map([["input.apng", bytes]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.apng", bytes);
    const input = retained ? { filesystem: fs, cwd: "/" } : files;
    const read = (name: string) => retained ? readFuseFile(fs, "/" + name) : files.get(name)!;
    expect(await runIdentifyCli(["-format", "%n %T %[fx:p{0,0}.r],%[fx:p{0,0}.g],%[fx:p{0,0}.b];", "APNG:input.apng"], input)).toEqual({ exitCode: 0, stdout: "3 20 1,0,0;3 40 0,1,0;3 20 0,0,1;", stderr: "" });
    expect(await runConvertCli(["APNG:input.apng", "out.gif"], input)).toMatchObject({ exitCode: 0, stderr: "" });
    const gif = await read("out.gif");
    expect(await sharp(gif, { animated: true }).metadata()).toMatchObject({ pages: 3, delay: [200, 400, 200], loop: 2 });
    for (const [page, color] of [[255, 0, 0], [0, 255, 0], [0, 0, 255]].entries()) {
      expect([...decodeImage(gif, { page }).data.slice(0, 3)]).toEqual(color);
    }
    expect(await runConvertCli(["APNG:input.apng", "-append", "strip.png"], input)).toMatchObject({ exitCode: 0 });
    const strip = decodeImage(await read("strip.png"));
    expect(strip).toMatchObject({ width: 16, height: 48 });
    for (const [index, color] of [[255, 0, 0], [0, 255, 0], [0, 0, 255]].entries()) expect([...strip.data.slice(index * 16 * 16 * 4, index * 16 * 16 * 4 + 3)]).toEqual(color);
    expect(await runConvertCli(["input.apng", "plain.gif"], input)).toMatchObject({ exitCode: 0 });
    expect((await sharp(await read("plain.gif")).metadata()).pages ?? 1).toBe(1);
  });
}

for (const highDepth of [false, true]) for (const retained of [false, true]) for (const disposal of [1, 2]) for (const coalesce of [false, true]) {
  it(`composes partial frames, restores previous canvas and skips the default image (retained=${retained}, disposal=${disposal}, coalesce=${coalesce}, highDepth=${highDepth})`, async () => {
    const bytes = await animation(true, true, disposal, highDepth), files = new Map<string, Uint8Array>([["input.png", bytes]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", bytes);
    const result = await runConvertCli([...(coalesce ? ["apng:input.png", "-coalesce", "-delete", "0,1"] : ["apng:input.png[2]"]), ...(highDepth ? ["-depth", "16", "PNG64:out.png"] : ["out.png"])], retained ? { filesystem: fs, cwd: "/" } : files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const image = decodeImage(retained ? await readFuseFile(fs, "/out.png") : files.get("out.png")!);
    expect(image).toMatchObject({ width: 16, height: 16 });
    const pixels = highDepth ? image.data16! : image.data, maximum = highDepth ? 65535 : 255, alpha = highDepth ? 32768 : 255;
    expect([...pixels.slice(0, 4)]).toEqual(disposal === 2 ? [maximum, 0, 0, alpha] : [0, 0, 0, 0]);
    expect([...pixels.slice(8 * 4, 8 * 4 + 4)]).toEqual([0, 0, maximum, alpha]);
  });
}
it("supports synchronous APNG stdin and rejects truncated animations", async () => {
  const bytes = await animation(), files = new Map<string, Uint8Array>();
  expect(runConvertCliSync(["APNG:-", "-append", "out.png"], files, bytes)).toMatchObject({ exitCode: 0 });
  expect(decodeImage(files.get("out.png")!)).toMatchObject({ height: 48 });
  expect(runConvertCliSync(["APNG:-", "bad.gif"], files, bytes.subarray(0, -20))).toMatchObject({ exitCode: 1 });
  expect(files.has("bad.gif")).toBe(false);
});

// libvips test/test-suite/images/apng-16bit.png (eef6e64bb3d956be6c3757873fa3e0631b65cd3e).
const rgba16Animation = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAAEEAYAAAD5YUI9AAAACGFjVEwAAAACAAAAAPONk3AAAAAaZmNUTAAAAAAAAAAEAAAABAAAAAAAAAAAAAEACgAAV3ID4QAAABZJREFUeJxj+P+fAQgaGHDROCWopwAAlHon4UjXhIkAAAAaZmNUTAAAAAEAAAACAAAAAgAAAAEAAAABAAEACgABY9nSNgAAABlmZEFUAAAAAnicY2Bg+P+fgaGBAUGjCQAArJIJ+cRskYIAAAAASUVORK5CYII=", "base64");

it.each(["sync", "buffered", "retained", "command"] as const)("preserves 16-bit SOURCE and OVER samples (%s)", async mode => {
  const files = new Map<string, Uint8Array>([["input.png", rgba16Animation]]);
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/input.png", rgba16Animation);
  for (const page of [0, 1]) {
    const args = [`APNG:input.png[${page}]`, "-depth", "16", "PNG64:out.png"];
    const argumentValues = createCommandArguments(args);
    let stderr = "";
    const result = mode === "command" ? { ...await createMagickCommand().execute({
      command: "magick", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }), stderr } : mode === "sync" ? runMagickCliSync(args, files) : await runMagickCli(args, mode === "buffered" ? files : { filesystem: fs, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const image = decodeImage(mode === "retained" || mode === "command" ? await readFuseFile(fs, "/out.png") : files.get("out.png")!);
    expect(image.data16).toBeDefined();
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
      const offset = (y * 4 + x) * 4;
      expect([...image.data16!.slice(offset, offset + 4)]).toEqual(page === 1 && x >= 1 && x <= 2 && y >= 1 && y <= 2 ? [21845, 43690, 0, 49152] : [65535, 0, 0, 32768]);
    }
  }
});

for (const highDepth of [false, true]) for (const disposal of [1, 2]) {
  it(`retains exact APNG canvases across repeated identify selections (depth=${highDepth}, disposal=${disposal})`, async () => {
    const bytes = await animation(true, true, disposal, highDepth), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", bytes);
    await withIdentifyFiles({ filesystem: fs, cwd: "/" }, undefined, new AbortController().signal, async read => {
      for (const page of [2, 0, 1, 2]) {
        expect(await read("APNG:/input.png", { page }, false, async (_metadata, _size, pixels) => {
          const { image, storage } = await pixels();
          expect(image).toMatchObject({ width: 16, height: 16, pages: 3, disposal: 2 });
          expect(await image.storedDelay!.at(page)).toBe(page === 1 ? 400 : 200);
          const data = new Uint8Array(await storage.read(image.storedData16?.position ?? image.position, 16 * 16 * 4 * (highDepth ? 2 : 1)));
          const samples = highDepth ? new Uint16Array(data.buffer) : data;
          const maximum = highDepth ? 65535 : 255, alpha = highDepth ? 32768 : 255;
          const expected: number[] = [];
          for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
            expected.push(...(page === 0 || page === 1 && x >= 8 || page === 2 && x < 8 && disposal === 2
              ? [maximum, 0, 0, alpha] : page === 1 ? [0, maximum, 0, alpha] : x >= 8 ? [0, 0, maximum, alpha] : [0, 0, 0, 0]));
          }
          expect([...samples]).toEqual(expected);
          return "checked";
        })).toHaveProperty("formatted", "checked");
      }
    });
  });
}
