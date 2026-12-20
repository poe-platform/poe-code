import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { decodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { rsvgConvertCommands } from "../../src/commands/rsvg-convert/index.js";

const stdin = '<svg width="12" height="8"><rect width="12" height="8" fill="red"/></svg>';

test("bundled rsvg-convert accepts decimal lengths and rejects malformed lengths", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(rsvgConvertCommands());
  try {
    for (const args of ["-w 12px --height=8px --left 2px --top=1px", "-w 12PX --height=8pX --left 2Px --top=1PX", "-w 1.2e1px --height=+8 --left 2 --top=1"]) {
      const result = await shell.exec(`rsvg-convert ${args} -o /Result.PNG`, { stdin });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "");
      const image = decodePng(await readFuseFile(fs, "/Result.PNG"));
      assert.deepEqual([image.width, image.height], [12, 8]);
      assert.deepEqual([...image.data], Array.from({ length: 96 }, (_, i) =>
        i % 12 >= 2 && i >= 12 ? [255, 0, 0, 255] : [0, 0, 0, 0]
      ).flat());
    }
    const output = await readFuseFile(fs, "/Result.PNG");
    for (const args of ["--left=2QQ", "-w 0xc", "--height=0b1000", "--left=0o2", '--top="1 px"']) {
      const invalid = await shell.exec(`rsvg-convert ${args} -o /Result.PNG`, { stdin });
      assert.equal(invalid.exitCode, 1);
      assert.equal(invalid.stdout, "");
      assert.ok(invalid.stderr.includes("Unsupported SVG length"));
      assert.deepEqual(await readFuseFile(fs, "/Result.PNG"), output);
    }
  } finally { await shell.dispose(); }
});
