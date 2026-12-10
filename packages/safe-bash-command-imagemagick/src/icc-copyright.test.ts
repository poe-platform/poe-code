import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage, encodeImage, readImageMetadata } from "@poe-code/image-ast/portable";

import { runMagickCli, runMagickCliSync } from "./index.js";

function profile(type: "text" | "desc" | "mluc", text: string) {
  const encoded = type === "mluc" ? Buffer.from(text + "\0", "utf16le").swap16() : Buffer.from(text + "\0ignored", "ascii");
  const start = type === "text" ? 8 : type === "desc" ? 12 : 28;
  const bytes = Buffer.alloc(144 + start + encoded.length);
  bytes.writeUInt32BE(bytes.length, 0);
  bytes.write("acsp", 36);
  bytes.writeUInt32BE(1, 128);
  bytes.write("cprt", 132);
  bytes.writeUInt32BE(144, 136);
  bytes.writeUInt32BE(start + encoded.length, 140);
  bytes.write(type, 144);
  if (type === "desc") bytes.writeUInt32BE(encoded.length, 152);
  if (type === "mluc") {
    bytes.writeUInt32BE(1, 152);
    bytes.writeUInt32BE(12, 156);
    bytes.write("enUS", 160);
    bytes.writeUInt32BE(encoded.length, 164);
    bytes.writeUInt32BE(28, 168);
  }
  bytes.set(encoded, 144 + start);
  return Uint8Array.from(bytes);
}

for (const mode of ["sync", "buffered", "retained"] as const) {
  for (const type of ["text", "desc", "mluc"] as const) {
    it(`reads profile copyright, preserving whitespace and pixels (${mode}, ${type})`, async () => {
      for (const copyright of ["Copyright (c) 1997 Heidelberger Druckmaschinen AG        ", "QA copyright control                                     "]) {
        const icc = profile(type, copyright);
        const input = encodeImage({ width: 1, height: 1, format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true, data: new Uint8Array([12, 34, 56, 255]), icc }, { format: "png" }).data;
        const files = new Map<string, Uint8Array>([["/input.png", input]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/input.png", input);
        const run = (args: string[]) => mode === "sync" ? runMagickCliSync(args, files)
          : runMagickCli(args, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
        for (const ping of [false, true]) {
          expect(await run(["identify", ...(ping ? ["-ping"] : []), "-format", "%[icc:copyright]|%[ICC:Copyright]", "/input.png"]))
            .toEqual({ exitCode: 0, stdout: `${copyright}|${copyright}`, stderr: "" });
        }
        expect(await run(["/input.png", "/output.png"])).toMatchObject({ exitCode: 0, stderr: "" });
        const output = mode === "retained" ? await readFuseFile(filesystem, "/output.png") : files.get("/output.png")!;
        expect(readImageMetadata(output).icc).toEqual(icc);
        expect(decodeImage(output).data).toEqual(decodeImage(input).data);
        expect(await run(["/output.png", "-set", "icc:copyright", "cached", "/cached.png"])).toMatchObject({ exitCode: 0 });
        expect(await run(["identify", "-format", "%[icc:copyright]", "/cached.png"]))
          .toEqual({ exitCode: 0, stdout: "cached", stderr: "" });
      }
    });
  }
}

it.each(["text", "desc", "mluc"] as const)("bounds copyright tag reads (%s)", async type => {
  const { readIccText } = await import("./icc-text.js");
  const bytes = profile(type, "Copyright  ");
  for (let length = 0; length < bytes.length; length++) {
    expect(readIccText(bytes.subarray(0, length), "cprt")).toBeUndefined();
  }
  for (const [offset, value] of [[128, 0xffffffff], [136, 0xffffffff], [136, 0], [140, 7], [140, 0xffffffff]]) {
    const malformed = bytes.slice();
    new DataView(malformed.buffer).setUint32(offset!, value!);
    expect(readIccText(malformed, "cprt")).toBeUndefined();
  }
});
