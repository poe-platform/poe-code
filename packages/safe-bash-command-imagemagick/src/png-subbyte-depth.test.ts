import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { inflateSync } from "node:zlib";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["command", "buffered", "retained", "sync"] as const) {
  for (const interlace of [false, true]) {
    for (const regard of [false, true]) {
      it.each([[2, 1, 1], [2, 2, 2], [2, 4, 4], [2, 8, 8], [3, 1, 2], [5, 2, 4], [17, 4, 8]])(`packs %i colors at requested depth %i (${mode}, interlace=${interlace}, regard=${regard})`, async (colors, requested, depth) => {
        const width = 1031, height = 3;
        const rgb = Uint8Array.from({ length: width * height * 3 }, (_, i) => Math.floor(i / 3) % colors + 2 - i % 3);
        const source = Buffer.concat([Buffer.from(`P6\n${width} ${height}\n255\n`), rgb]);
        const files = new Map([["/input.ppm", source as Uint8Array]]), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/input.ppm", source);
        const argv = ["/input.ppm", ...(regard ? ["-regard-warnings"] : []), "-define", "png:color-type=3", "-define", `png:bit-depth=${requested}`, ...(interlace ? ["-interlace", "PNG"] : []), "/out.png"];
        const errors: Uint8Array[] = [];
        const argumentValues = createCommandArguments(argv);
        const result = mode === "command" ? await createMagickCommand().execute({
          command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes.slice()); } }
        }) : mode === "sync" ? runMagickCliSync(argv, files)
          : await runMagickCli(argv, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
        const fallback = depth > requested;
        expect(result.exitCode).toBe(fallback && regard ? 1 : 0);
        expect("stderr" in result ? result.stderr : Buffer.concat(errors).toString()).toBe(fallback ? "magick: Cannot write image with defined png:bit-depth or png:color-type\n" : "");
        const bytes = Buffer.from(mode === "command" || mode === "retained" ? await readFuseFile(filesystem, "/out.png") : files.get("/out.png")!);
        expect([bytes[24], bytes[25], bytes[28]]).toEqual([depth, 3, interlace ? 1 : 0]);
        expect(decodeImage(bytes).data).toEqual(Uint8Array.from({ length: width * height * 4 }, (_, i) => i % 4 === 3 ? 255 : rgb[Math.floor(i / 4) * 3 + i % 4]!));
        if (!interlace && depth < 8) {
          const chunks: Uint8Array[] = [];
          let palette = Buffer.alloc(0);
          for (let pos = 8; pos < bytes.length;) {
            const length = bytes.readUInt32BE(pos), type = bytes.toString("ascii", pos + 4, pos + 8);
            if (type === "IDAT") chunks.push(bytes.subarray(pos + 8, pos + 8 + length));
            if (type === "PLTE") palette = bytes.subarray(pos + 8, pos + 8 + length);
            pos += length + 12;
          }
          const raw = inflateSync(Buffer.concat(chunks)), stride = 1 + Math.ceil(width * depth / 8);
          expect(raw.length).toBe(stride * height);
          for (let y = 0; y < height; y++) {
            expect(raw[y * stride]).toBe(0);
            for (let x = 0; x < width; x++) {
              const index = (raw[y * stride + 1 + ((x * depth) >>> 3)]! >>> (8 - depth - x * depth % 8)) & ((1 << depth) - 1);
              expect(Array.from(palette.subarray(index * 3, index * 3 + 3))).toEqual(Array.from(rgb.subarray((y * width + x) * 3, (y * width + x) * 3 + 3)));
            }
          }
        }
      });
    }
  }
}

for (const retained of [false, true]) {
  it(`captures sub-byte depth separately for each write, retained=${retained}`, async () => {
    const files = new Map<string, Uint8Array>(), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const result = await runMagickCli(["xc:red", "xc:blue", "+append", "-define", "png:color-type=3", "-define", "png:bit-depth=2", "-write", "/two.png", "-define", "png:bit-depth=4", "-write", "/four.png", "-define", "png:bit-depth=8", "/eight.png"], retained ? { filesystem:filesystem, cwd: "/" } : files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    for (const [path, depth] of [["/two.png", 2], ["/four.png", 4], ["/eight.png", 8]] as const) {
      const bytes = retained ? await readFuseFile(filesystem, path) : files.get(path)!;
      expect([bytes[24], bytes[25]]).toEqual([depth, 3]);
      expect(Array.from(decodeImage(bytes).data)).toEqual([255, 0, 0, 255, 0, 0, 255, 255]);
    }
  });
}
