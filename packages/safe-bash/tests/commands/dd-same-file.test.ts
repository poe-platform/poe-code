import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { ddCommands, evalSyncDd } from "../../src/commands/dd/index.js";

test("bundled dd defers named copies without snapshot reads or writes", () => {
  const operations: string[] = [];
  const result = evalSyncDd(undefined, ["if=/input", "of=/input", "status=none"], () => {
    operations.push("read");
    return new TextEncoder().encode("abcd");
  }, () => { operations.push("write"); return true; });
  assert.equal(result, undefined);
  assert.deepEqual(operations, []);
});

for (const substitution of [false, true]) {
  test(`bundled dd truncates shared input and copies distinct files, substitution=${substitution}`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs }).use(ddCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    const input = new TextEncoder().encode("abcd");
    for (const output of ["/input", "/output"]) {
      await writeFuseFile(fs, "/input", input);
      const command = `dd if=/input of=${output} status=none`;
      const result = await shell.exec(substitution ? `result=$(${command})` : command);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      assert.deepEqual(await readFuseFile(fs, output), output === "/input" ? new Uint8Array() : input);
      if (output !== "/input") assert.deepEqual(await readFuseFile(fs, "/input"), input);
    }
  });
}
