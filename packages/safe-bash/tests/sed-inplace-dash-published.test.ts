import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { sedCommands } from "../src/commands/sed/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { Shell } from "../src/shell/index.js";

for (const literal of [false, true]) {
  test(`bundled sed edits dash as a filename in-place, exists=${literal}`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(sedCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    await writeFuseFile(fs, "/input", Buffer.from("a\nb\n"));
    if (literal) await writeFuseFile(fs, "/-", Buffer.from("a literal\n"));
    const result = await shell.exec("sed -i 's/a/z/' - input", { stdin: "a stdin\n" });
    assert.equal(result.exitCode, literal ? 0 : 2, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, literal ? "" : "sed: can't read -: No such file or directory\n");
    assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), "z\nb\n");
    if (literal) assert.equal(Buffer.from(await readFuseFile(fs, "/-")).toString(), "z literal\n");
  });
}
