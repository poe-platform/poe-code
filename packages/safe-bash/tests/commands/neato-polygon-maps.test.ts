import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem } from "../../src/core.js";
import { neatoCommands } from "../../src/commands/neato/index.js";

test("bundled neato maps a diamond outline and keeps nonpolygon maps rectangular", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(neatoCommands());
  try {
    const stdin = 'digraph Places { a[shape=diamond,URL="/a"] }';
    const polygon = await shell.exec("neato -Tcmapx", { stdin });
    assert.equal(polygon.exitCode, 0, polygon.stderr);
    assert.equal(polygon.stderr, "");
    assert.ok(polygon.stdout.includes('shape="poly"'));
    assert.ok(polygon.stdout.includes('href="/a"'));
    const values = polygon.stdout.split('coords="')[1]!.split('"')[0]!.split(",").map(Number);
    assert.equal(values.length, 8);
    assert.equal(new Set(values.filter((_, i) => i % 2 === 0)).size, 3);
    assert.equal(new Set(values.filter((_, i) => i % 2 === 1)).size, 3);
    const rectangle = await shell.exec("neato -Tcmapx_np", { stdin });
    assert.equal(rectangle.exitCode, 0, rectangle.stderr);
    assert.ok(rectangle.stdout.includes('shape="rect"'));
  } finally {
    await shell.dispose();
  }
});
