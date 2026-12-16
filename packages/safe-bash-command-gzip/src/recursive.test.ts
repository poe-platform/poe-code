import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "safe-bash-contracts";
import { helloMember, run } from "./test-helpers.js";

// GNU gzip's per-file contract: a failed child reports failure but valid siblings
// still produce output; existing destinations and failed inputs remain intact.
test("recursive gzip processes siblings around a conflicting child", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/dir");
  for (const name of ["before", "conflict", "after"]) {
    await writeFuseFile(fs, `/dir/${name}`, Buffer.from(name));
  }
  await writeFuseFile(fs, "/dir/conflict.gz", helloMember);
  const result = await run("gzip", ["-qr", "dir"], undefined, { fs });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout.length, 0);
  assert.ok(result.stderr.includes("/dir/conflict.gz"), result.stderr);
  assert.equal(result.stderr.trim().split("\n").length, 1);
  for (const name of ["before", "after"]) {
    assert.equal(gunzipSync(await readFuseFile(fs, `/dir/${name}.gz`)).toString(), name);
    await assert.rejects(statFusePath(fs, `/dir/${name}`), { code: "ENOENT" });
  }
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/dir/conflict.gz")), helloMember);
  assert.equal(Buffer.from(await readFuseFile(fs, "/dir/conflict")).toString(), "conflict");
});

test("recursive gunzip keeps valid plans across an unsupported nested child", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/dir/nested", { recursive: true });
  await writeFuseFile(fs, "/dir/before.gz", helloMember);
  await writeFuseFile(fs, "/dir/nested/unknown", helloMember);
  await writeFuseFile(fs, "/dir/nested/after.gz", helloMember);
  const result = await run("gunzip", ["-r", "dir"], undefined, { fs });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout.length, 0);
  assert.ok(result.stderr.includes("unknown gzip suffix"), result.stderr);
  for (const name of ["before", "nested/after"]) {
    assert.equal(Buffer.from(await readFuseFile(fs, `/dir/${name}`)).toString(), "hello\n");
    await assert.rejects(statFusePath(fs, `/dir/${name}.gz`), { code: "ENOENT" });
  }
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/dir/nested/unknown")), helloMember);
});

test("recursive zcat recovers from an unreadable child without changing inputs", async () => {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/dir");
  for (const name of ["before.gz", "denied.gz", "after.gz"]) {
    await writeFuseFile(memory, `/dir/${name}`, helloMember);
  }
  const result = await run("zcat", ["-r", "dir"], undefined, { fs: { ...memory,
    async lookup(parent, name, options) {
      if (new TextDecoder().decode(name) === "denied.gz") throw new FsError("EACCES", { path: "/dir/denied.gz" });
      return memory.lookup(parent, name, options);
    },
  } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout.toString(), "hello\nhello\n");
  assert.ok(result.stderr.includes("/dir/denied.gz"), result.stderr);
  for (const name of ["before.gz", "denied.gz", "after.gz"]) {
    assert.deepEqual(Buffer.from(await readFuseFile(memory, `/dir/${name}`)), helloMember);
  }
});
