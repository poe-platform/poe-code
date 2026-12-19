import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffprobeCommands } from "../src/commands/ffprobe/index.js";
import fixtures from "./fixtures/jpeg-orientation.json" with { type: "json" };

// Recorded FFprobe WASM 5.1.4 output, checked against FFmpeg n7.0.2.
// APP1 is inserted after SOI; every case shares the same coded 4 × 2 JPEG.
for (const fixture of fixtures.cases) {
  test(`bundled ffprobe preserves JPEG orientation: ${fixture.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffprobeCommands());
    try {
      const bytes = Buffer.from(fixtures.jpegHex.slice(0, 4) + fixture.app1Hex + fixtures.jpegHex.slice(4), "hex");
      await writeFuseFile(fs, "/in.jpg", bytes);
      const result = await shell.exec(`ffprobe -v error -show_entries ${fixture.entries} -of json /in.jpg`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), fixture.expected);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
