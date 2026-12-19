import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffprobeCommands } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe 7.0.2 result, independently confirmed with FFprobe WASM 5.1.4.
const png = "89504e470d0a1a0a0000000d49484452000000020000000108020000007b40e8dd00000009744558745469746c65004d6170625ed4740000000b74455874417574686f720052656ee9756f98d60000000f49444154789c63f8cfc0c0f09f010007ff01ff017f89a70000000049454e44ae426082";

test("bundled ffprobe preserves PNG Latin-1 frame tags and selection", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffprobeCommands());
  try {
    await writeFuseFile(fs, "/in.png", Buffer.from(png, "hex"));
    for (const selection of ["", "=Title,gamma"]) {
      const result = await shell.exec(`ffprobe -v error -show_entries frame=width,height:frame_tags${selection} -of json /in.png`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), {
        frames: [{ width: 2, height: 1, tags: selection ? { Title: "Map" } : { Title: "Map", Author: "René" } }]
      });
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
