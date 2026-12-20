import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { rsvgConvertCommands } from "../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert rejects repeated aliases without replacing output", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(rsvgConvertCommands());
  try {
    await writeFuseFile(fs, "/out.png", new TextEncoder().encode("original"));
    const result = await shell.exec("rsvg-convert -w 6 --width 6 -o out.png", {
      stdin: '<svg width="12" height="8"><rect width="3" height="2" fill="yellow"/></svg>'
    });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "rsvg-convert: option --width cannot be used multiple times\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.png")), "original");
  } finally { await shell.dispose(); await fs.destroy(); }
});
