import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createNeatoCommands } from "../../src/commands/graphviz/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled neato expands edge map URLs through the shell", async () => {
  const shell = new Shell({
    fs: createMemoryFuseFileSystem(),
    commands: new CommandRegistry(createNeatoCommands())
  });
  try {
    const result = await shell.exec("neato -Tcmapx", {
      stdin: String.raw`digraph Places { a -> b [URL="/\G/\T/\H/\E/\L",label="road"] }`
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const regions = result.stdout.split("\n").filter((line) => line.includes("href="));
    assert.ok(regions.length > 0);
    for (const region of regions)
      assert.ok(region.includes('href="/Places/a/b/a-&gt;b/road"'), region);
  } finally {
    await shell.dispose();
  }
});
