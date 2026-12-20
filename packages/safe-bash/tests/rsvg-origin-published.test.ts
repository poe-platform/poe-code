import assert from "node:assert/strict";
import { test } from "node:test";
import { decodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { rsvgConvertCommands } from "../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert ranks author CSS above normal user CSS and below important user CSS", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(rsvgConvertCommands());
  try {
    const source = '<svg width="16" height="8"><style>.a { fill:red }</style><rect class="a" id="embedded" width="8" height="8"/><rect id="inline" x="8" width="8" height="8" style="fill:red !important"/></svg>';
    for (const [important, color] of [["", [255, 0, 0, 255]], ["!important", [0, 0, 255, 255]]] as const) {
      await writeFuseFile(fs, "/theme.css", new TextEncoder().encode(`#embedded, #inline { fill:blue ${important} }`));
      const result = await shell.exec("rsvg-convert --stylesheet=/theme.css -o out.png", { stdin: source });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      const image = decodePng(await readFuseFile(fs, "/out.png"));
      for (const x of [4, 12]) {
        const offset = (4 * image.width + x) * 4;
        assert.deepEqual([...image.data.subarray(offset, offset + 4)], color);
      }
    }
  } finally { await shell.dispose(); await fs.destroy(); }
});
