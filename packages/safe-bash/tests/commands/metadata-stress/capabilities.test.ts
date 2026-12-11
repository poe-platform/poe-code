import { mkdirFusePath, readFuseDirectory, readFuseFile, setattrFusePath, statFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "../../../src/contracts/index.js";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../../../src/fs/overlay/index.js";
import { createReadOnlyFuseFileSystem } from "../../../src/fs/readonly/index.js";
import { MockS3Client, createS3FuseFileSystem } from "../../../src/fs/s3/index.js";
import { createWebDavFuseFileSystem } from "../../../src/fs/webdav/index.js";
import { MockDav } from "../../fs/webdav/mock.js";
import { Shell, metadataCommands, standardCommands } from "../../../src/index.js";
import { run, snapshot } from "./helpers.js";

for (const backend of ["memory", "mount", "overlay", "s3", "webdav", "readonly"] as const) test(`metadata actual ${backend} capabilities and shell workflow`, async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/work", { mode: 0o755 });
  await writeFuseFile(backing, "/work/file", Uint8Array.of(0, 255, 10), { mode: 0o640 });
  const original = await snapshot(backing);
  let fs: FuseFileSystem;
  const upper = createMemoryFuseFileSystem();
  if (backend === "mount") fs = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/work",core:createMemoryFuseFileSystem(),readOnly:false}]);
  else if (backend === "overlay") fs = createOverlayFuseFileSystem({ lower: createReadOnlyFuseFileSystem(backing), upper });
  else if (backend === "readonly") fs = createReadOnlyFuseFileSystem(backing);
  else if (backend === "s3") fs = createS3FuseFileSystem({ bucket: "metadata", transport: new MockS3Client({ buckets: ["metadata"] }) });
  else if (backend === "webdav") fs = createWebDavFuseFileSystem({ baseUrl: "https://metadata.test/dav/", fetch: new MockDav().fetch });
  else fs = backing;
  if (!["memory", "overlay", "readonly"].includes(backend)) {
    await mkdirFusePath(fs, "/work", { recursive: true });
    await writeFuseFile(fs, "/work/file", Uint8Array.of(0, 255, 10));
  }
  const before = await snapshot(fs);
  const fields = await run("stat", ["-c%s:%a:%F", "file"], fs);
  assert.equal(fields.exitCode, 0, fields.stderr);
  assert.equal(fields.stdout.toString(), `3:${((await statFusePath(fs, "/work/file")).mode! & 0o7777).toString(8)}:regular file\n`);
  const permissions = backend !== "s3" && backend !== "webdav" && backend !== "readonly";
  const mode = await run("chmod", ["600", "file"], fs);
  const temporary = await run("mktemp", ["private.XXXXXX"], fs);
  if (!permissions) {
    assert.equal(mode.exitCode, 1);
    assert.equal(temporary.exitCode, 1);
    assert.match(mode.stderr, backend === "readonly" ? /EROFS/u : /ENOTSUP/u);
    assert.match(temporary.stderr, backend === "readonly" ? /EROFS/u : /ENOTSUP/u);
    assert.deepEqual(await snapshot(fs), before);
    await assert.rejects(setattrFusePath(fs, "/work/file", {mode:0o600}), error => error instanceof FsError && error.code === (backend === "readonly" ? "EROFS" : "ENOTSUP"));
    const dryRun = await run("mktemp", ["-u", "preview.XXXX"], fs);
    assert.equal(dryRun.exitCode, 0, dryRun.stderr);
    assert.match(dryRun.stdout.toString(), /^preview\.[a-zA-Z0-9]{4}\n$/u);
    assert.deepEqual(await snapshot(fs), before);
  } else {
    assert.equal(mode.exitCode, 0, mode.stderr);
    assert.equal(temporary.exitCode, 0, temporary.stderr);
    assert.equal((await statFusePath(fs, "/work/file")).mode! & 0o777, 0o600);
    const created = `/work/${temporary.stdout.toString().trimEnd()}`;
    assert.equal((await statFusePath(fs, created)).mode! & 0o777, 0o600);
    assert.deepEqual(await readFuseFile(fs, created), new Uint8Array());
    const shell = new Shell({ fs: fs, cwd: "/work" }).use(standardCommands()).use(metadataCommands());
    try {
      const result = await shell.exec('file=$(mktemp job.XXXXXX); printf "binary-ready" > "$file"; chmod u=rw,go= "$file"; stat -c "%a:%s" "$file" | cat');
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "600:12\n");
      assert.equal(result.stderr, "");
      const names = (await readFuseDirectory(fs, "/work")).map(entry => Buffer.from(entry.name).toString());
      assert.equal(names.length, 3);
      const job = names.find(name => name.startsWith("job."));
      assert.ok(job);
      assert.equal(Buffer.from(await readFuseFile(fs, `/work/${job}`)).toString(), "binary-ready");
    } finally { await shell.dispose(); }
  }
  assert.deepEqual(await readFuseFile(fs, "/work/file"), Uint8Array.of(0, 255, 10));
  if (backend === "overlay" || backend === "readonly") assert.deepEqual(await snapshot(backing), original);
});

test("MemoryFS enforces owner bits but does not implement host identities", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/file", Uint8Array.of(1));
  assert.equal((await run("chmod", ["000", "file"], fs)).exitCode, 0);
  assert.equal((await statFusePath(fs, "/work/file")).mode! & 0o777, 0);
  await assert.rejects(readFuseFile(fs, "/work/file"), error => error instanceof FsError && error.code === "EACCES");
  await assert.rejects(writeFuseFile(fs, "/work/file", Uint8Array.of(2)), error => error instanceof FsError && error.code === "EACCES");
  assert.equal((await run("stat", ["-c%a", "file"], fs)).stdout.toString(), "0\n");
  assert.equal((await run("chmod", ["600", "file"], fs)).exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/work/file"), Uint8Array.of(1));
});

test("recursive chmod refuses a protected mount root before adding permissions", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", Uint8Array.of(17), { mode: 0o640 });
  const root = createMemoryFuseFileSystem();
  const fs = createMountFuseFileSystem([{path:'/',core:root,readOnly:false},{path:"/work",core:backing,readOnly:false}]);
  const result = await run("chmod", ["-R", "777", "/work"], fs);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /EBUSY/u);
  assert.equal((await statFusePath(backing, "/")).mode! & 0o777, 0o755);
  assert.equal((await statFusePath(backing, "/file")).mode! & 0o777, 0o640);
  assert.equal((await statFusePath(root, "/")).mode! & 0o777, 0o755);
  const explicit = await run("chmod", ["-R", "--no-preserve-root", "777", "/work"], fs);
  assert.equal(explicit.exitCode, 1);
  assert.match(explicit.stderr, /EBUSY/u);
  assert.equal((await statFusePath(backing, "/")).mode! & 0o777, 0o755);
  assert.equal((await statFusePath(backing, "/file")).mode! & 0o777, 0o640);
  assert.equal((await statFusePath(root, "/")).mode! & 0o777, 0o755);
});
