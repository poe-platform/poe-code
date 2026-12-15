import assert from "node:assert/strict";
import test from "node:test";
import { statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { chmodCommands } from "../../src/commands/chmod/index.js";

for (const substitution of [false, true]) {
  test(`bundled chmod preserves option prefixes through ${substitution ? "substitution" : "direct execution"}`, async t => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/-r", Uint8Array.of(1), { mode: 0o650 });
    await writeFuseFile(fs, "/file", Uint8Array.of(7), { mode: 0o777 });
    const shell = new Shell({ fs, cwd: "/" }).use(chmodCommands());
    t.after(() => shell.dispose());
    const source = "chmod --ref -r /file && chmod --preserve-ro -x /file && chmod --no-preserve-ro -r --help";
    const result = await shell.exec(substitution ? `result=$(${source})` : source);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    if (substitution) assert.equal(result.stdout, "");
    else assert.ok(result.stdout.startsWith("Usage: chmod "), result.stdout);
    assert.equal((await statFusePath(fs, "/file")).mode! & 0o777, 0o640);
    assert.equal((await statFusePath(fs, "/-r")).mode! & 0o777, 0o650);
  });
}
