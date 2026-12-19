import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createNeatoCommands } from "../../src/commands/graphviz/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled neato follows linked edges with polygon hit regions", async () => {
  const shell = new Shell({
    fs: createMemoryFuseFileSystem(),
    commands: new CommandRegistry(createNeatoCommands())
  });
  try {
    const result = await shell.exec("neato -Tcmapx", {
      stdin: 'digraph Places { a->b[edgeURL="/road",edgetooltip="Route",edgetarget="win"] }'
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const regions = result.stdout.split("\n").filter((line) => line.includes('href="/road"'));
    assert.ok(regions.length > 0);
    for (const region of regions) {
      assert.ok(region.includes('shape="poly"'), region);
      assert.ok(region.includes('title="Route"'), region);
      assert.ok(region.includes('target="win"'), region);
    }
  } finally {
    await shell.dispose();
  }
});
