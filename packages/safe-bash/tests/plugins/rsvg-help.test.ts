import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { rsvgConvertCommands } from "../../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert help aliases return identical usage with invalid SVG stdin", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(rsvgConvertCommands());
  try {
    const long = await shell.exec("rsvg-convert --help", { stdin: "not SVG" });
    const short = await shell.exec("rsvg-convert '-?'", { stdin: "not SVG" });
    assert.equal(long.exitCode, 0);
    assert.equal(long.stderr, "");
    assert.ok(long.stdout.startsWith("Usage: rsvg-convert"));
    assert.equal(short.exitCode, long.exitCode);
    assert.equal(short.stderr, long.stderr);
    assert.equal(short.stdout, long.stdout);
  } finally { await shell.dispose(); }
});
