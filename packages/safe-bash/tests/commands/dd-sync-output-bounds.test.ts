import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { ddCommands, evalSyncDd } from "../../src/commands/dd/index.js";

test("bundled dd declines oversized destination replacements and preserves small tails", (t) => {
  const input = new TextEncoder().encode("x");
  const args = ["of=/output", "conv=notrunc", "status=none"];
  const write = t.mock.fn((_path: string, _data: Uint8Array) => true);
  assert.equal(evalSyncDd(input, args, () => new Uint8Array(16385), write), undefined);
  assert.equal(write.mock.callCount(), 0);
  const existing = new TextEncoder().encode("abc");
  assert.equal(evalSyncDd(input, args, () => existing, write), "");
  assert.deepEqual(write.mock.calls[0]?.arguments[1], new TextEncoder().encode("xbc"));
});

test("dd command substitution preserves a large destination through fallback", async (t) => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(ddCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const existing = new Uint8Array(16385).fill(97);
  await writeFuseFile(fs, "/output", existing);
  const result = await shell.exec("result=$(dd of=/output conv=notrunc status=none)", { stdin: "x" });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  existing[0] = 120;
  assert.deepEqual(await readFuseFile(fs, "/output"), existing);
});
