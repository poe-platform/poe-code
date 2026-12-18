import assert from "node:assert/strict";
import test from "node:test";
import { statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { chmodCommands } from "../../src/commands/chmod/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";

for (const substitution of [false, true]) test(`bundled chmod honors verbosity order through ${substitution ? "substitution" : "direct execution"}`, async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/same", new Uint8Array(), { mode: 0o644 });
  await writeFuseFile(fs, "/it's", new Uint8Array(), { mode: 0o600 });
  const shell = new Shell({ fs }).use(chmodCommands()).use(printfCommands());
  t.after(() => shell.dispose());
  const source = 'chmod -vc 644 /same "/it\'s"';
  const result = await shell.exec(substitution ? `result=$(${source}); printf '%s\\n' "$result"` : source);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, 'mode of "/it\'s" changed from 0600 (rw-------) to 0644 (rw-r--r--)\n');
  assert.equal(result.stderr, "");
  assert.equal((await statFusePath(fs, "/it's")).mode! & 0o7777, 0o644);
});

test("bundled chmod reports inaccessible operands with quiet verbose output", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(chmodCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("chmod -vf 644 /missing");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "'/missing' could not be accessed\n");
  assert.equal(result.stderr, "");
});
