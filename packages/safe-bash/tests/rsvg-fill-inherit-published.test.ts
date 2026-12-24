import assert from "node:assert/strict";
import { test } from "node:test";
import { decodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { rsvgConvertCommands } from "../src/commands/rsvg-convert/index.js";

for (const [name, root, parent, child, rgba] of [
  ["explicit fill inheritance", "", 'fill="red"', 'fill="inherit"', [255, 0, 0, 255]],
  ["ordinary fill inheritance", "", 'fill="red"', "", [255, 0, 0, 255]],
  ["inherited currentColor", 'color="red"', 'fill="currentColor"', 'fill="inherit"', [255, 0, 0, 255]],
  ["inline style inheritance", "", 'style="fill:red"', 'style="fill:inherit"', [255, 0, 0, 255]],
  ["root initial fill", 'fill="inherit"', 'fill="inherit"', 'fill="inherit"', [0, 0, 0, 255]],
  ["inherited no fill", "", 'fill="none"', 'fill="inherit"', [0, 0, 0, 0]],
] as const) {
  test(`bundled rsvg-convert resolves ${name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(rsvgConvertCommands());
    try {
      const source = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="24" ${root}><g ${parent}><rect x="2" y="2" width="8" height="8" ${child}/></g></svg>`;
      await writeFuseFile(fs, "/in.svg", new TextEncoder().encode(source));
      const result = await shell.exec("rsvg-convert in.svg -o out.png");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      const image = decodePng(await readFuseFile(fs, "/out.png"));
      assert.equal(image.width, 32);
      assert.equal(image.height, 24);
      for (let y = 0; y < image.height; y++) {
        for (let x = 0; x < image.width; x++) {
          const offset: number = (y * image.width + x) * 4;
          assert.deepEqual([...image.data.subarray(offset, offset + 4)],
            x >= 2 && x < 10 && y >= 2 && y < 10 ? rgba : [0, 0, 0, 0], `pixel (${x},${y})`);
        }
      }
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}
