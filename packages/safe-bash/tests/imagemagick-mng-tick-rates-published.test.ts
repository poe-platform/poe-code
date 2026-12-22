import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createMagickCommand, createIdentifyCommand } from "../src/commands/imagemagick/index.js";

// Recorded ImageMagick 7.1.2-35 Q16-HDRI results for three opaque 2x2 frames.
// Equal raw delay counts select the first frame's clock, even when rates differ.
for (const reference of [
  { delays: ["1x30", "1x24", "1x30"], clock: 30, fram: [], term: 1, displayed: "3 3 3 " },
  { delays: ["1x30", "1x30", "1x30"], clock: 30, fram: [], term: 1, displayed: "3 3 3 " },
  { delays: ["20", "20", "20"], clock: 5, fram: [], term: 1, displayed: "20 20 20 " },
  { delays: ["10", "25", "40"], clock: 100, fram: [10, 25, 40], term: 40, displayed: "10 25 40 " },
]) {
  test(`bundled MNG preserves native timing for ${reference.delays.join(", ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const context = {
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } },
    };
    try {
      const result = await createMagickCommand().execute({ ...context, command: "magick", args: [
        "-size", "2x2", ...["red", "lime", "blue"].flatMap((color, index) =>
          ["(", "-delay", reference.delays[index]!, `xc:${color}`, ")"]),
        "-loop", "3", "mng:/out.raw",
      ] });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), "");
      const bytes = Buffer.from(await readFuseFile(fs, "/out.raw"));
      assert.deepEqual([...bytes.subarray(0, 8)], [138, 77, 78, 71, 13, 10, 26, 10]);
      const clocks: number[] = [], delays: number[] = [], terms: number[][] = [];
      let frames = 0;
      for (let offset = 8; offset < bytes.length;) {
        const length = bytes.readUInt32BE(offset);
        const type = bytes.toString("ascii", offset + 4, offset + 8);
        const data = bytes.subarray(offset + 8, offset + 8 + length);
        if (type === "MHDR") clocks.push(data.readUInt32BE(8));
        if (type === "FRAM") delays.push(data.readUInt32BE(6));
        if (type === "TERM") terms.push([data.readUInt32BE(2), data.readUInt32BE(6)]);
        if (type === "IHDR") frames++;
        offset += length + 12;
      }
      assert.deepEqual(clocks, [reference.clock]);
      assert.deepEqual(delays, reference.fram);
      assert.deepEqual(terms, [[reference.term, 3]]);
      assert.equal(frames, 3);

      const identified = await createIdentifyCommand().execute({ ...context, command: "identify",
        args: ["-format", "%T ", "mng:/out.raw"] });
      assert.equal(identified.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stdout).toString(), reference.displayed);
      stdout.length = 0;
      const decoded = await createMagickCommand().execute({ ...context, command: "magick",
        args: ["mng:/out.raw", "-depth", "8", "rgba:-"] });
      assert.equal(decoded.exitCode, 0, Buffer.concat(stderr).toString());
      assert.deepEqual([...Buffer.concat(stdout)], [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255]]
        .flatMap(pixel => Array.from({ length: 4 }, () => pixel).flat()));
      assert.equal(Buffer.concat(stderr).toString(), "");
    } finally { await fs.destroy(); }
  });
}
