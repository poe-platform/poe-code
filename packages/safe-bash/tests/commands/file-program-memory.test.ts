import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { awkCommands } from "../../src/commands/awk/index.js";
import { sedCommands } from "../../src/commands/sed/index.js";
import { Shell } from "../../src/shell/index.js";

for (const [name, source] of [["sed", "s/x/y/"], ["awk", '{ print "y" }']] as const) {
  test(`published ${name} admits file programs before reading and recovers after denial`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(sedCommands()).use(awkCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    await writeFuseFile(fs, "/script", new TextEncoder().encode(source));
    const read = t.mock.method(fs, "read");
    await assert.rejects(shell.exec(`${name} -f /script`, { limits: { maxMemoryBytes: 0 } }), { limit: "maxMemoryBytes" });
    assert.equal(read.mock.callCount(), 0, "a rejected script must never reach backend allocation");
    const result = await shell.exec(`${name} -f /script`, { stdin: "x\n", limits: { maxMemoryBytes: 4096 } });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "y\n", ""]);
  });
}
