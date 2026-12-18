import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";
import { Shell } from "../../src/shell/index.js";
import { ddCommands, evalSyncDd } from "../../src/commands/dd/index.js";

test("bundled sync dd consults the filesystem for device-shaped paths", () => {
  const bytes = new TextEncoder().encode("abc");
  assert.equal(evalSyncDd(undefined, ["if=/dev/zero", "bs=1", "count=1", "status=none"], () => bytes), "a");
  let written: Uint8Array | undefined;
  assert.equal(evalSyncDd(bytes, ["of=/dev/null", "status=none"], undefined,
    (_path, data) => { written = data; return true; }), "");
  assert.deepEqual(written, bytes);
});

test("bundled dd command substitution preserves ordinary files at device paths", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, deviceView: "provided" }).use(ddCommands()).use(printfCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await mkdirFusePath(fs, "/dev");
  const bytes = new TextEncoder().encode("abc");
  await writeFuseFile(fs, "/dev/zero", bytes);
  const result = await shell.exec('value=$(dd if=/dev/zero bs=1 count=1 status=none); printf "%s" "$value"');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "a");
  assert.equal(result.stderr, "");
  const output = await shell.exec("value=$(dd of=/dev/null status=none)", { stdin: "abc" });
  assert.equal(output.exitCode, 0);
  assert.equal(output.stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/dev/null"), bytes);
});
