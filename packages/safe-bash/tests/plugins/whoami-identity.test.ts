import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { whoamiCommands } from "../../src/commands/whoami/index.js";

test("whoami preserves unresolved effective UID failures through the shell", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(whoamiCommands({ euid: 12345 }));
  t.after(() => shell.dispose());
  const result = await shell.exec("USER=wrong whoami");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "whoami: cannot find name for user ID 12345\n");
  shell.use(whoamiCommands({ euid: 0, replace: true }));
  const known = await shell.exec("USER=wrong whoami");
  assert.equal(known.exitCode, 0);
  assert.equal(known.stdout, "root\n");
  assert.equal(known.stderr, "");
});

test("whoami skips malformed accounts and redirects original username bytes", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/etc");
  const name = Buffer.from([0xff, 0x80, 0x61]);
  await writeFuseFile(fs, "/etc/passwd", Buffer.concat([
    Buffer.from("wrong:x:0x10:16::/:/bin/sh\nincomplete:x:16\n"),
    name, Buffer.from(":x:16:16::/:/bin/sh\n"),
  ]));
  const shell = new Shell({ fs }).use(whoamiCommands({ euid: 16 }));
  t.after(() => shell.dispose());
  const result = await shell.exec("whoami > /name");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/name")), Buffer.concat([name, Buffer.from("\n")]));
});
