import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFileSystem } from "../../src/fs/memory/index.js";
import { createMountFileSystem } from "../../src/fs/mount/index.js";
import { run } from "./helpers.js";

test("cross-device mv refuses unavailable atomic publication without modifying either side", async () => {
  const root = createMemoryFileSystem(), destination = createMemoryFileSystem();
  await root.writeFile("/a", Buffer.from("source"));
  await destination.writeFile("/a", Buffer.from("intended"));
  const fs = createMountFileSystem({ root, mounts: { "/dest": destination } });
  fs.fuse!.publish = undefined;
  const result = await run("mv", ["/a", "/dest/a"], { fs });
  assert.equal(result.exitCode, 1, result.stderr);
  assert.match(result.stderr, /ENOTSUP/u);
  assert.equal(Buffer.from(await root.readFile("/a")).toString(), "source");
  assert.equal(Buffer.from(await destination.readFile("/a")).toString(), "intended");
});

test("cross-device mv still publishes a missing destination", async () => {
  const root = createMemoryFileSystem(), destination = createMemoryFileSystem();
  await root.writeFile("/a", Buffer.from("source"));
  const fs = createMountFileSystem({ root, mounts: { "/dest": destination } });
  const result = await run("mv", ["/a", "/dest/a"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(Buffer.from(await destination.readFile("/a")).toString(), "source");
  await assert.rejects(root.stat("/a"), { code: "ENOENT" });
});

test("same-device mv still replaces an existing regular file", async () => {
  const fs = createMemoryFileSystem();
  await fs.writeFile("/a", Buffer.from("source"));
  await fs.writeFile("/b", Buffer.from("target"));
  const result = await run("mv", ["/a", "/b"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(Buffer.from(await fs.readFile("/b")).toString(), "source");
  await assert.rejects(fs.stat("/a"), { code: "ENOENT" });
});

test("cross-device mv rejects moving a directory into itself via a symlink ancestor with EINVAL before copying", async () => {
  const fs = createMemoryFileSystem();
  await fs.mkdir("/src/sub", { recursive: true });
  await fs.writeFile("/src/sub/file.txt", Buffer.from("payload"));
  await fs.symlink("/src/sub", "/link");
  fs.fuse!.rename = async () => { throw Object.assign(new Error("EXDEV: cross-device link not permitted"), { code: "EXDEV" }); };
  const result = await run("mv", ["/src", "/link/into-self"], { fs });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /EINVAL/u);
  await assert.rejects(fs.lstat("/src/sub/into-self"), { code: "ENOENT" });
  assert.equal(Buffer.from(await fs.readFile("/src/sub/file.txt")).toString(), "payload");
});
