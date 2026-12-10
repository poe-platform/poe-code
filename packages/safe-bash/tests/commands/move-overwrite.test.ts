import { mkdirFusePath, readFuseFile, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../src/fs/mount/index.js";
import { run } from "./helpers.js";

test("cross-device mv refuses unavailable atomic publication without modifying either side", async () => {
  const root = createMemoryFuseFileSystem(), destination = createMemoryFuseFileSystem();
  await writeFuseFile(root, "/a", Buffer.from("source"));
  await writeFuseFile(destination, "/a", Buffer.from("intended"));
  const fs = createMountFuseFileSystem([{path:'/',core:root,readOnly:false},{path:"/dest",core:destination,readOnly:false}]);
  delete fs.publish;
  const result = await run("mv", ["/a", "/dest/a"], { fs });
  assert.equal(result.exitCode, 1, result.stderr);
  assert.match(result.stderr, /ENOTSUP/u);
  assert.equal(Buffer.from(await readFuseFile(root, "/a")).toString(), "source");
  assert.equal(Buffer.from(await readFuseFile(destination, "/a")).toString(), "intended");
});

test("cross-device mv still publishes a missing destination", async () => {
  const root = createMemoryFuseFileSystem(), destination = createMemoryFuseFileSystem();
  await writeFuseFile(root, "/a", Buffer.from("source"));
  const fs = createMountFuseFileSystem([{path:'/',core:root,readOnly:false},{path:"/dest",core:destination,readOnly:false}]);
  const result = await run("mv", ["/a", "/dest/a"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(Buffer.from(await readFuseFile(destination, "/a")).toString(), "source");
  await assert.rejects(statFusePath(root, "/a"), { code: "ENOENT" });
});

test("same-device mv still replaces an existing regular file", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", Buffer.from("source"));
  await writeFuseFile(fs, "/b", Buffer.from("target"));
  const result = await run("mv", ["/a", "/b"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(Buffer.from(await readFuseFile(fs, "/b")).toString(), "source");
  await assert.rejects(statFusePath(fs, "/a"), { code: "ENOENT" });
});

test("cross-device mv rejects moving a directory into itself via a symlink ancestor with EINVAL before copying", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/src/sub", { recursive: true });
  await writeFuseFile(fs, "/src/sub/file.txt", Buffer.from("payload"));
  await symlinkFusePath(fs, "/src/sub", "/link");
  fs.rename = async () => { throw Object.assign(new Error("EXDEV: cross-device link not permitted"), { code: "EXDEV" }); };
  const result = await run("mv", ["/src", "/link/into-self"], { fs });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /EINVAL/u);
  await assert.rejects(statFusePath(fs, "/src/sub/into-self", {followFinal:false}), { code: "ENOENT" });
  assert.equal(Buffer.from(await readFuseFile(fs, "/src/sub/file.txt")).toString(), "payload");
});
