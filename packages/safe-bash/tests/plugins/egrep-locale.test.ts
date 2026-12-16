import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { egrepCommands } from "../../src/commands/egrep/index.js";

test("bundled egrep preserves Unicode matches, byte offsets, redirects and statuses", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/", env: { LC_ALL: "C.UTF-8" } }).use(egrepCommands());
  t.after(() => shell.dispose());
  const input = new TextEncoder().encode("ÉéÀ\n");
  await writeFuseFile(fs, "/input", input);
  const matched = await shell.exec("egrep -iob '[é]' /input > /output");
  assert.equal(matched.exitCode, 0, matched.stderr);
  assert.equal(matched.stderr, "");
  assert.equal(matched.stdout, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), "0:É\n2:é\n");
  const missing = await shell.exec("egrep '[ç]' /input");
  assert.equal(missing.exitCode, 1, missing.stderr);
  assert.equal(missing.stdout, "");
  assert.equal(missing.stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/input"), input);
});
