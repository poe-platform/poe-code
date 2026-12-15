import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { chmodCommands } from "../../src/commands/chmod/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";

test("bundled chmod follows directory links through the shell", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/tree");
  await mkdirFusePath(fs, "/outside");
  await writeFuseFile(fs, "/outside/file", Uint8Array.of(1), { mode: 0o600 });
  await symlinkFusePath(fs, "/outside", "/tree/link");
  const shell = new Shell({ fs }).use(chmodCommands()).use(printfCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("chmod -RL 755 /tree");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal((await statFusePath(fs, "/outside/file")).mode! & 0o777, 0o755);
});

test("bundled chmod applies no-dereference in command substitution and reports invalid traversal", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", Uint8Array.of(1), { mode: 0o600 });
  await symlinkFusePath(fs, "/file", "/link");
  const shell = new Shell({ fs }).use(chmodCommands()).use(printfCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("result=$(chmod -hv 640 /link); printf '%s\\n' \"$result\"");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "mode of '/link' changed from 0777 (rwxrwxrwx) to 0640 (rw-r-----)\n");
  assert.equal(result.stderr, "");
  assert.equal((await statFusePath(fs, "/file")).mode! & 0o777, 0o600);
  assert.equal((await statFusePath(fs, "/link", { followFinal: false })).mode! & 0o777, 0o640);
  const rejected = await shell.exec("chmod -RP --dereference 755 /file");
  assert.equal(rejected.exitCode, 1);
  assert.equal(rejected.stdout, "");
  assert.equal(rejected.stderr, "chmod: -R --dereference requires either -H or -L\n");
  assert.equal((await statFusePath(fs, "/file")).mode! & 0o777, 0o600);
});
