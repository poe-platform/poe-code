import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { gzipCommands } from "../../src/commands/gzip/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("published recursive gzip processes valid siblings despite a destination conflict", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(gzipCommands());
  t.after(() => shell.dispose());
  await mkdirFusePath(fs, "/dir");
  await writeFuseFile(fs, "/dir/first", Buffer.from("first"));
  await writeFuseFile(fs, "/dir/last", Buffer.from("last"));
  await writeFuseFile(fs, "/dir/conflict", Buffer.from("input"));
  await writeFuseFile(fs, "/dir/conflict.gz", Buffer.from("existing"));
  const result = await shell.exec("gzip -qr /dir");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("/dir/conflict.gz"), result.stderr);
  for (const name of ["first", "last"]) {
    assert.equal(gunzipSync(await readFuseFile(fs, `/dir/${name}.gz`)).toString(), name);
    await assert.rejects(statFusePath(fs, `/dir/${name}`), { code: "ENOENT" });
  }
  assert.equal(Buffer.from(await readFuseFile(fs, "/dir/conflict")).toString(), "input");
  assert.equal(Buffer.from(await readFuseFile(fs, "/dir/conflict.gz")).toString(), "existing");
});
