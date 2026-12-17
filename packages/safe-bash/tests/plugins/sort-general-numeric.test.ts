import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem, Shell, sortCommands } from "../../src/index.js";

test("public sort retains extended numeric precision for unique, check and merge output", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, env: { LC_ALL: "C" } }).use(sortCommands());
  try {
    const result = await shell.exec("sort -gu", { stdin: "9007199254740993\n9007199254740992\n9007199254740992\n" });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "9007199254740992\n9007199254740993\n");
    const checked = await shell.exec("sort -gCs", { stdin: "9007199254740993\n9007199254740992\n" });
    assert.equal(checked.exitCode, 1);
    assert.equal(checked.stdout, "");
    assert.equal(checked.stderr, "");
    await writeFuseFile(fs, "/first", Buffer.from("9007199254740993\n"));
    await writeFuseFile(fs, "/second", Buffer.from("9007199254740992\n"));
    const merged = await shell.exec("sort -gms /first /second -o /result");
    assert.equal(merged.exitCode, 0);
    assert.equal(merged.stdout, "");
    assert.equal(merged.stderr, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/result")).toString(), result.stdout);
    assert.equal(Buffer.from(await readFuseFile(fs, "/first")).toString(), "9007199254740993\n");
    assert.equal(Buffer.from(await readFuseFile(fs, "/second")).toString(), "9007199254740992\n");
  } finally { await shell.dispose(); }
});
