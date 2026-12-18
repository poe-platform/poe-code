import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createLsCommand } from "./index.js";

for (const directories of [false, true]) {
  test(`ls stops on the first closed pipe with ${directories ? "directories" : "files"}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await mkdirFusePath(fs, "/d");
    const args = ["/d/a", "/d/b", "/d/z"];
    for (const path of args) {
      if (directories) await mkdirFusePath(fs, path);
      else await writeFuseFile(fs, path, new Uint8Array());
    }
    const lookup = t.mock.method(fs, "lookup");
    const open = t.mock.method(fs, "opendir");
    const release = t.mock.method(fs, "releasedir");
    const diagnostics = t.mock.fn(async () => {});
    let live = 0;
    let lookupsAtWrite = 0;
    const writes = t.mock.fn(async () => {
      lookupsAtWrite = lookup.mock.callCount();
      throw new FsError("EPIPE");
    });
    const context: CommandContext = {
      command: "ls", args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { write: writes }, stderr: { write: diagnostics },
      memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
    };
    assert.equal((await createLsCommand().execute(context)).exitCode, 141);
    assert.equal(writes.mock.callCount(), 1);
    assert.equal(diagnostics.mock.callCount(), 0);
    assert.equal(lookup.mock.callCount(), lookupsAtWrite, "no later filesystem work");
    assert.equal(open.mock.callCount(), release.mock.callCount());
    assert.equal(live, 0);
  });
}

test("ls continues past missing operands", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/present", new Uint8Array());
  let stdout = "", stderr = "";
  const context: CommandContext = {
    command: "ls", args: ["/missing", "/present"], fs, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  };
  assert.equal((await createLsCommand().execute(context)).exitCode, 2);
  assert.equal(stdout, "/present\n");
  assert.ok(stderr.includes("/missing"));
});
