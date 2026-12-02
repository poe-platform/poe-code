import { expect, it } from "vitest";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts";
import { makeChunk, canvasChunk } from "../../image-ast/src/codecs/png-chunks.js";
import { decodeImage } from "@poe-code/image-ast";
import { createIdentifyCommand, createMagickCommand, runConvertCli, runConvertCliSync, runIdentifyCli, runIdentifyCliSync } from "./index.js";

// ImageMagick www/image/black.png, with only vpAg dimensions and its CRC changed.
const input = Uint8Array.from(Buffer.from("89504e470d0a1a0a0000000d494844520000004000000040010000000082124c7300000002624b47440000aa8d2332000000097048597300000048000000480046c96b3e00000009767041670000008000000060006e9fc2760000000f4944415478da63601805a3807c000002400001e04d1d440000000049454e44ae426082", "hex"));

for (const mode of ["command", "async", "sync"] as const) {
  it.each([false, true])(`identifies virtual page separately from raster dimensions (${mode}, ping=%s)`, async ping => {
    const files = new Map([["/input.png", input]]), fs = new MemoryFileSystem();
    await fs.writeFile("/input.png", input);
    const args = [...(ping ? ["-ping"] : []), "-format", "%wx%h %[page]", "/input.png"];
    let stdout = "";
    const result = mode === "command" ? await createIdentifyCommand().execute({ command: "identify",
      args: createCommandArguments(args).args, cwd: "/", env: {}, fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { write: async bytes => { stdout += new TextDecoder().decode(bytes); } }, stderr: { write: async () => {} } })
      : mode === "sync" ? runIdentifyCliSync(args, files) : await runIdentifyCli(args, files);
    expect(result.exitCode).toBe(0);
    expect("stdout" in result ? result.stdout : stdout).toBe("64x64 128x96");
  });

  it.each(["copy", "flatten", "repage", "explicit", "original", "canvas", "physical", "background"])(`preserves PNG page and flatten pixels (${mode}, %s)`, async operation => {
    let source = input;
    if (["original", "canvas", "physical", "background"].includes(operation)) {
      const chunks: Uint8Array[] = [input.subarray(0, 8)];
      for (let offset = 8; offset < input.length;) {
        const length = new DataView(input.buffer, input.byteOffset + offset).getUint32(0);
        const type = new TextDecoder().decode(input.subarray(offset + 4, offset + 8));
        if (type === "vpAg") {
          if (operation === "canvas") chunks.push(canvasChunk({ width: 128, height: 96, x: 0, y: 0 }));
          if (operation === "original") {
            const payload = new Uint8Array(9), view = new DataView(payload.buffer);
            view.setUint32(0, 64); view.setUint32(4, 64);
            chunks.push(makeChunk("vpAg", payload));
          }
        } else if (type === "bKGD" && operation === "background") chunks.push(makeChunk("bKGD", Uint8Array.of(0, 1)));
        else chunks.push(input.subarray(offset, offset + length + 12));
        offset += length + 12;
      }
      source = Uint8Array.from(Buffer.concat(chunks));
    }
    const files = new Map([["/input.png", source]]), fs = new MemoryFileSystem();
    await fs.writeFile("/input.png", source);
    const args = ["/input.png", ...(operation === "repage" ? ["+repage"] : operation === "explicit" ? ["-page", "100x80"] : []),
      ...(operation === "copy" ? [] : ["-background", "white", "-flatten"]), "/out.png"];
    const result = mode === "command" ? await createMagickCommand().execute({ command: "magick",
      args: createCommandArguments(args).args, cwd: "/", env: {}, fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { write: async () => {} }, stderr: { write: async () => {} } })
      : mode === "sync" ? runConvertCliSync(args, files) : await runConvertCli(args, files);
    expect(result).toMatchObject({ exitCode: 0 });
    const output = decodeImage(mode === "command" ? await fs.readFile("/out.png") : files.get("/out.png")!);
    const width = (operation === "flatten" || operation === "canvas") ? 128 : operation === "explicit" ? 100 : 64;
    const height = (operation === "flatten" || operation === "canvas") ? 96 : operation === "explicit" ? 80 : 64;
    expect([output.width, output.height]).toEqual([width, height]);
    if (operation === "copy") expect(output.virtualCanvas).toEqual({ width: 128, height: 96, x: 0, y: 0 });
    if (operation === "physical") expect(output.resolution).toEqual({ x: 72, y: 72, unit: "unknown" });
    if (operation === "background") expect(decodeImage(source).backgroundColor).toEqual({ r: 255, g: 255, b: 255, a: 255 });
    const pixels = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4, value = x < 64 && y < 64 ? 0 : 255;
      pixels.set([value, value, value, 255], i);
    }
    expect(output.data).toEqual(pixels);
  });
}
