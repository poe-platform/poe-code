import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

for (const [geometry, hash] of [
  ["3x2", "24544f4b05bd4fc0d0f2346af56e5e1c30d0bf082020628cf50cb604e0f06509"],
  ["9x7", "73aa9e2ff3aa502c6cb44f7c22392e6b1c0fce1f9d41f94cec3e95b82eb17f50"]
]) {
  test(`bundled ImageMagick accepts filter window aliases when resizing to ${geometry}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    const pixels = Buffer.from(Array.from({ length: 6 * 4 }, (_, i) => {
      const x = i % 6, y = Math.floor(i / 6);
      return [(47 * x + 19 * y) % 256, (13 * x + 71 * y) % 256, (97 * x + 29 * y) % 256, [255, 128, 0, 64][(x + y) % 4]!];
    }).flat());
    try {
      await writeFuseFile(fs, "/in.pam", Buffer.concat([
        Buffer.from("P7\nWIDTH 6\nHEIGHT 4\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"), pixels
      ]));
      for (const names of [["Hann", "Hanning", "HaNn_InG"], ["Blackman", "Black_man"], ["SincFast", "Sinc_Fast"], ["Bartlett", "Bart_lett"]]) {
        let canonical: Uint8Array | undefined;
        for (const name of names) {
          const result = await shell.exec(`magick /in.pam -filter Sinc -define filter:window=${name} -resize '${geometry}!' -depth 8 -write png32:/out.gif -write rgba:/out.raw -format '%wx%h:%[colorspace];' info:`);
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stderr, "");
          assert.equal(result.stdout, `${geometry}:sRGB;`);
          const output = await readFuseFile(fs, "/out.raw");
          if (canonical) assert.deepEqual(output, canonical, name);
          else canonical = output;
          if (names[0] === "Hann") {
            // Complete RGBA8 bytes agreed by ImageMagick 7.1.2-35 and 7.1.2-38 Q16-HDRI.
            assert.equal(createHash("sha256").update(output).digest("hex"), hash, name);
          }
        }
      }
      const converted = await shell.exec(`convert /in.pam -filter Sinc -define filter:window=Hanning -resize '${geometry}!' -depth 8 rgba:/convert.raw`);
      assert.equal(converted.exitCode, 0, converted.stderr);
      assert.equal(createHash("sha256").update(await readFuseFile(fs, "/convert.raw")).digest("hex"), hash);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
