import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { rsvgConvertCommands } from "../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert preserves inset EPS import bounds", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(rsvgConvertCommands());
  const input = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="0.5in" height="0.25in" viewBox="0 0 48 24"><rect x="3" y="3" width="42" height="18" fill="#264653"/></svg>');
  try {
    await writeFuseFile(fs, "/diagram.svg", input);
    const result = await shell.exec("rsvg-convert -f eps diagram.svg -o diagram.eps");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/diagram.svg"), input);
    const output = new TextDecoder().decode(await readFuseFile(fs, "/diagram.eps"));
    assert.ok(output.includes("%%BoundingBox: 2 2 34 16\n"));
    assert.ok(output.includes("%%PageBoundingBox: 2 2 34 16\n"));
  } finally { await shell.dispose(); await fs.destroy(); }
});
