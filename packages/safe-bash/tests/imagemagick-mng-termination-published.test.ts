import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createMagickCommand } from "../src/commands/imagemagick/index.js";

// Recorded ImageMagick 7.1.2-35 / 7.1.2-38 behavior: one iteration omits
// TERM; otherwise its delay uses the last count and the first frame's rate.
for (const mixedRates of [false, true]) for (const loop of [1, 4, 0]) {
  test(`bundled MNG termination: mixed rates=${mixedRates}, loop=${loop}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const context = {
      command: "magick", fs, cwd: "/", env: {}, stdin: (async function* () {})(), signal: AbortSignal.timeout(10000),
      stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } }
    };
    const colors = [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255]];
    const delays = mixedRates ? ["12x24", "25x100", "2x100"] : ["50", "25", "2"];
    try {
      for (const [index, color] of colors.entries()) {
        await writeFuseFile(fs, `/f${index}.pam`, Buffer.concat([
          Buffer.from("P7\nWIDTH 3\nHEIGHT 2\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
          Buffer.from(Array.from({ length: 6 }, () => color).flat())
        ]));
      }
      const args = colors.flatMap((_, index) => ["(", "-delay", delays[index]!, "-dispose",
        ["None", "Background", "Previous"][index]!, `/f${index}.pam`, ")"]);
      const encoded = await createMagickCommand().execute({ ...context,
        args: [...args, "-reverse", "-loop", String(loop), "mng:/out.mng"] });
      assert.equal(encoded.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), "");
      assert.equal(stdout.length, 0);
      const bytes = Buffer.from(await readFuseFile(fs, "/out.mng"));
      assert.deepEqual([...bytes.subarray(0, 8)], [138, 77, 78, 71, 13, 10, 26, 10]);
      let ticks = 0;
      const terms: { delay: number; iterations: number }[] = [];
      for (let offset = 8; offset < bytes.length;) {
        const length = bytes.readUInt32BE(offset);
        const type = bytes.toString("ascii", offset + 4, offset + 8);
        if (type === "MHDR") ticks = bytes.readUInt32BE(offset + 16);
        if (type === "TERM") terms.push({
          delay: bytes.readUInt32BE(offset + 10) * 1000 / ticks,
          iterations: bytes.readUInt32BE(offset + 14)
        });
        offset += length + 12;
      }
      assert.deepEqual(terms, loop === 1 ? [] : [{ delay: mixedRates ? 120 : 500, iterations: loop || 0x7fffffff }]);
      const decoded = await createMagickCommand().execute({ ...context,
        args: ["/out.mng", "-depth", "8", "-write", "rgba:/pixels", "-format", "%T;", "info:"] });
      assert.equal(decoded.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), "");
      assert.equal(Buffer.concat(stdout).toString(), `2;25;${loop === 1 || mixedRates ? 25 : 50};`);
      assert.deepEqual([...await readFuseFile(fs, "/pixels")],
        colors.toReversed().flatMap(color => Array.from({ length: 6 }, () => color).flat()));
    } finally { await fs.destroy(); }
  });
}
