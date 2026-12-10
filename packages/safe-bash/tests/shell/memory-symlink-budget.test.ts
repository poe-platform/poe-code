import { readlinkFusePath } from "@poe-code/safe-fs/runtime-core";


import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { standardCommands } from "../../src/commands/index.js";
import { cloudflareWorkerLimits } from "../../src/shell/worker-limits.js";

test("provided-device Worker shell bounds cyclic memory symlink expansion", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs, deviceView: "provided", limits: cloudflareWorkerLimits }).use(standardCommands());
  context.after(() => shell.dispose());
  const created = await shell.exec('x=a/; for ((i=0; i<16; i++)); do x="$x$x"; done; x="$x${x:0:65536}"; ln -s "l/$x" /l');
  assert.deepEqual([created.exitCode, created.stdout, created.stderr], [0, "", ""]);
  assert.equal((await readlinkFusePath(fs, "/l")).length, 196_610);
  const result = await shell.exec("cat /l");
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "", "cat: ENAMETOOLONG: name too long, resolve '/l'\n"]);
  assert.equal(await readlinkFusePath(fs, "/l"), `l/${"a/".repeat(98_304)}`);
  assert.equal((await shell.exec("echo healthy")).stdout, "healthy\n");
});
