import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createConvertCommand, createMagickCommand } from "../src/commands/imagemagick/index.js";

// TGA 2.0 footer recorded from ImageMagick 7.1.2-38: no extension or developer area.
const footer = Buffer.from("000000000000000054525545564953494f4e2d5846494c452e00", "hex");

for (const alpha of [false, true]) {
  test(`bundled ImageMagick honors tga:write-footer for ${alpha ? "RGBA" : "RGB"}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const channels = alpha ? 4 : 3;
    const colors = [[17, 91, 203, 0], [245, 63, 29, 64], [51, 217, 119, 128], [187, 33, 249, 255]];
    const pixels = [0, 0, 1, 2, 3, 2, 3, 1, 0, 3, 3, 2].flatMap(index => colors[index]!.slice(0, channels));
    try {
      await writeFuseFile(fs, "/in.pam", Buffer.concat([
        Buffer.from(`P7\nWIDTH 4\nHEIGHT 3\nDEPTH ${channels}\nMAXVAL 255\nTUPLTYPE ${alpha ? "RGB_ALPHA" : "RGB"}\nENDHDR\n`),
        Buffer.from(pixels)
      ]));
      // Both command aliases share the renderer; exercise its matrix once, then convert.
      for (const setting of ["default", "true", "false", "convert"]) {
        const command = setting === "convert" ? createConvertCommand() : createMagickCommand();
        const enabled = setting === "true" || setting === "convert";
        const stderr: Uint8Array[] = [];
        const result = await command.execute({
          command: command.name,
          args: ["/in.pam", "-compress", "RLE", ...(setting === "default" ? [] : ["-define", `tga:write-footer=${enabled}`]), "/out.tga"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
          stdout: { async write() { assert.fail("Unexpected stdout"); } },
          stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
        });
        assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
        assert.equal(Buffer.concat(stderr).toString(), "");
        const output = await readFuseFile(fs, "/out.tga");
        assert.deepEqual([...output.subarray(0, 18)], [0, 0, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4, 0, 3, 0, channels * 8, alpha ? 40 : 32]);

        // Decode RLE and top-origin BGR(A) independently of the product decoder.
        const raster: number[][] = [];
        let offset = 18;
        while (raster.length < 12) {
          assert.ok(offset < output.length, "Missing TGA RLE packet");
          const packet = output[offset++]!;
          const count = (packet & 127) + 1;
          assert.ok(raster.length + count <= 12, "TGA packet exceeds the image");
          let pixel: number[] = [];
          for (let i = 0; i < count; i++) {
            if (i === 0 || !(packet & 128)) {
              assert.ok(offset + channels <= output.length, "Truncated TGA pixel");
              pixel = [output[offset + 2]!, output[offset + 1]!, output[offset]!];
              if (alpha) pixel.push(output[offset + 3]!);
              offset += channels;
            }
            raster.push(pixel);
          }
        }
        const decoded = raster.flat();
        assert.deepEqual(decoded, pixels, setting);
        assert.deepEqual(Buffer.from(output.subarray(offset)), enabled ? footer : Buffer.alloc(0), setting);
      }
    } finally { await fs.destroy(); }
  });
}
