import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { ddCommands, evalSyncDd } from "../../src/commands/dd/index.js";

test("bundled sync dd rejects an invalid earlier status", () => {
  assert.equal(evalSyncDd(new TextEncoder().encode("a"), ["status=bad", "status=none"]), undefined);
});

test("bundled dd rejects an invalid earlier status in command substitution without truncation", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(ddCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const original = new TextEncoder().encode("keep");
  await writeFuseFile(fs, "/output", original);
  const result = await shell.exec("result=$(dd of=/output status=bad status=none)", { stdin: "a" });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("invalid status level: 'bad'"));
  assert.deepEqual(await readFuseFile(fs, "/output"), original);

  const valid = await shell.exec("dd status=noxfer status=none", { stdin: "a" });
  assert.equal(valid.exitCode, 0);
  assert.equal(valid.stdout, "a");
  assert.equal(valid.stderr, "");
});
