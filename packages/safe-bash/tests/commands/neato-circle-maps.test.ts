import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell/shell.js";
import { neatoCommands } from "../../src/commands/neato/index.js";

test("bundled neato writes circular client and server image-map regions", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(neatoCommands());
  try {
    const stdin =
      'graph { dpi=72; a [shape=doublecircle,fixedsize=true,width=1,height=1,URL="/a"] }';
    const client = await shell.exec("neato -Tcmapx", { stdin });
    assert.equal(client.exitCode, 0, client.stderr);
    assert.ok(client.stdout.includes('shape="circle"'));
    const coords = client.stdout.split('coords="')[1]!.split('"')[0]!;
    assert.equal(coords.split(",").length, 3);
    assert.equal(Number(coords.split(",")[2]), 36);
    const server = await shell.exec("neato -Timap", { stdin });
    assert.equal(server.exitCode, 0, server.stderr);
    assert.equal(server.stdout, `base referer\ncircle /a ${coords}\n`);
  } finally {
    await shell.dispose();
  }
});
