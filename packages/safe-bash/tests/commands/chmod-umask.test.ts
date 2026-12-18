import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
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

// Recorded GNU coreutils 9.4: with umask 022, =r replaces 0666 with 0444.
// Unlike -w above, assignment clears existing permissions masked by the umask.
for (const source of ["chmod =r /file", "result=$(chmod =r /file)"]) {
  test(`bundled chmod assigns permissions with omitted who through ${source}`, async t => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", Uint8Array.of(7), { mode: 0o666 });
    const shell = new Shell({ fs }).use(chmodCommands());
    t.after(() => shell.dispose());
    const result = await shell.exec(`umask 022; ${source}`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal((await statFusePath(fs, "/file")).mode! & 0o7777, 0o444);
    assert.deepEqual(await readFuseFile(fs, "/file"), Uint8Array.of(7));
  });
}

for (const source of ["chmod -+x /file", "result=$(chmod -+x /file)"]) {
  test(`bundled chmod accepts an empty minus operation through ${source}`, async t => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", new Uint8Array(), { mode: 0o644 });
    const shell = new Shell({ fs }).use(chmodCommands());
    t.after(() => shell.dispose());
    const result = await shell.exec(`umask 022; ${source}`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal((await statFusePath(fs, "/file")).mode! & 0o7777, 0o755);
  });
}

for (const source of ["chmod '+100,-010' /file", "result=$(chmod '+100,-010' /file)"]) {
  test(`bundled chmod accepts numeric clauses through ${source}`, async t => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", new Uint8Array(), { mode: 0o644 });
    const shell = new Shell({ fs }).use(chmodCommands());
    t.after(() => shell.dispose());
    const result = await shell.exec(`umask 022; ${source}`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal((await statFusePath(fs, "/file")).mode! & 0o7777, 0o744);
  });
}
