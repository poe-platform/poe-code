import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

// Four 2x2 GIF frames: red, green, blue, yellow. Admission and exact RGBA
// recorded with ImageMagick 7.1.2-35 Q16-HDRI, with and without -coalesce.
const input = Buffer.from("47494638396102000200f00000ff000000000021ff0b4e45545343415045322e30030102000021f90404070000002c000000000200020000020284510021f904080d0000002c00000000020002008000ff00000000020284510021f9040c080000002c0000000002000200800000ff000000020284510021f90404000000002c000000000200020080ffff0000000002028451003b", "hex");

for (const coalesce of [false, true]) {
  test(`bundled GIF scene selection admits the decode list before selection (coalesce=${coalesce})`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
      await writeFuseFile(fs, "/in.gif", input);
      for (const [limit, selection] of [[1, "0"], [1, "2"], [4, "1-3"]] as const) {
        const result = await shell.exec(`magick -limit list-length ${limit} '/in.gif[${selection}]' ${coalesce ? "-coalesce" : ""} -depth 8 rgba:/out.raw`);
        assert.equal(result.exitCode, 1, `limit=${limit}, selection=${selection}: ${result.stderr}`);
        assert.ok(result.stderr.includes("list length exceeds limit"), result.stderr);
        assert.equal(result.stdout, "");
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => Buffer.from(entry.name).toString()), ["in.gif"]);
      }
      for (const [limit, selection, pixels] of [
        [4, "0", "ff0000ff".repeat(4)],
        [4, "2", "0000ffff".repeat(4)],
        [5, "0", "ff0000ff".repeat(4)],
        [5, "2", "0000ffff".repeat(4)],
        [5, "1-3", "00ff00ff".repeat(4) + "0000ffff".repeat(4) + "ffff00ff".repeat(4)]
      ] as const) {
        const result = await shell.exec(`magick -limit list-length ${limit} '/in.gif[${selection}]' ${coalesce ? "-coalesce" : ""} -depth 8 rgba:/out.raw`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, "");
        assert.equal(Buffer.from(await readFuseFile(fs, "/out.raw")).toString("hex"), pixels);
      }
      assert.deepEqual(await readFuseFile(fs, "/in.gif"), new Uint8Array(input));
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
