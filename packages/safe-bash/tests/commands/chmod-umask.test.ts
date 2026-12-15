import assert from "node:assert/strict";
import test from "node:test";
import { statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { chmodCommands } from "../../src/commands/chmod/index.js";

for (const source of ["chmod -w /file", "result=$(chmod -w /file)"]) {
  test(`bundled chmod preserves umask warnings through ${source}`, async t => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", new Uint8Array(), { mode: 0o666 });
    const shell = new Shell({ fs }).use(chmodCommands());
    t.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "chmod: '/file': new permissions are r--rw-rw-, not r--r--r--\n");
    assert.equal((await statFusePath(fs, "/file")).mode! & 0o7777, 0o466);
    const accepted = await shell.exec("chmod -- -w /file");
    assert.equal(accepted.exitCode, 0);
    assert.equal(accepted.stdout, "");
    assert.equal(accepted.stderr, "");
  });
}
