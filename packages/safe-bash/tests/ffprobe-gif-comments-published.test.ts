import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffprobeCommands } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe 7.0.2 results, independently confirmed with FFprobe WASM 5.1.4.
// Comments follow the global palette in this three-frame GIF.
const header = "47494638396104000400f00000ff0000000000";
const frames = "21ff0b4e45545343415045322e30030100000021f904000a0000002c0000000004000400000204848f09050021f904005a0000002c0000000004000400800080000000000204848f09050021f904000a0000002c0000000004000400800000ff0000000204848f0905003b";

for (const [name, extensions, comment] of [
  ["single subblock", "21fe0363617400", "cat"],
  ["joined subblocks", "21fe0363617403646f6700", "catdog"],
  ["replacement extension", "21fe036361740021fe03646f6700", "dog"]
]) {
  test(`bundled ffprobe reads GIF ${name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffprobeCommands());
    try {
      await writeFuseFile(fs, "/in.gif", Buffer.from(header + extensions + frames, "hex"));
      for (const entries of ["format_tags=comment", "format_tags"]) {
        const result = await shell.exec(`ffprobe -v error -show_entries ${entries} -of json /in.gif`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(JSON.parse(result.stdout), { format: { tags: { comment } } });
      }
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
