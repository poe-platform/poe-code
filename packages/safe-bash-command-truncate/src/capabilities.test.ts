import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "safe-bash-contracts";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, statFusePath, symlinkFusePath, mkdirFusePath, renameFusePath } from "@poe-code/safe-fs";
import { run, withoutBlockMetadata, wrapped } from "./fixtures.js";

for (const [size, expected] of [["2", 1024], ["+2", 1029], ["-2", 0], ["<2", 5], [">2", 1024], ["/2", 0], ["%2", 1024], ["0", 0]] as const) {
  test(`block units ${size} are scaled before relative arithmetic`, async () => {
    const fs = withoutBlockMetadata(createMemoryFuseFileSystem());
    await writeFuseFile(fs, "/file", new Uint8Array(5));
    assert.equal((await run(["-os", size, "file"], fs, { ioBlockSize: () => 512n })).exitCode, 0);
    assert.equal((await statFusePath(fs, "/file")).size, BigInt(expected));
  });
}

for (const size of [0, -1, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
  test(`invalid block size ${size} never changes existing contents`, async () => {
    const fs = withoutBlockMetadata(createMemoryFuseFileSystem());
    await writeFuseFile(fs, "/file", Uint8Array.of(255));
    assert.equal((await run(["-os1", "file"], fs, { ioBlockSize: () => size as unknown as bigint })).exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, "/file"), Uint8Array.of(255));
  });
}

test("block multiplication and relative extension overflow keep per-file effects", async () => {
  const fs = withoutBlockMetadata(createMemoryFuseFileSystem());
  assert.equal((await run(["-os9223372036854775807", "first", "second"], fs, { ioBlockSize: () => 2n })).stderr,
    "truncate: overflow in 9223372036854775807 * 2 byte blocks for file 'first'\ntruncate: overflow in 9223372036854775807 * 2 byte blocks for file 'second'\n");
  assert.equal((await statFusePath(fs, "/first")).size, 0n);
  assert.equal((await statFusePath(fs, "/second")).size, 0n);
  await writeFuseFile(fs, "/file", Uint8Array.of(1));
  assert.equal((await run(["-s+9223372036854775807", "file"], fs)).stderr, "truncate: overflow extending size of file 'file'\n");
  assert.equal((await statFusePath(fs, "/file")).size, 1n);
});

// GNU coreutils 9.7 C-locale diagnostic; a virtual seek avoids a huge file.
for (const size of ["%2", "+1"]) {
  test(`signed-size overflow ${size} reports extension failure without resizing`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/ref");
    await writeFuseFile(fs, "/file", Uint8Array.of(1, 2, 3));
    const host = wrapped(fs, {
      async setattr() { assert.fail("overflow must not resize a file"); },
    });
    assert.deepEqual(await run(["-rref", `-s${size}`, "file", "new"], host, { seekEnd: () => (1n << 63n) - 1n }), {
      exitCode: 1, stdout: "",
      stderr: "truncate: overflow extending size of file 'file'\ntruncate: overflow extending size of file 'new'\n",
    });
    assert.deepEqual(await readFuseFile(fs, "/file"), Uint8Array.of(1, 2, 3));
    assert.equal((await statFusePath(fs, "/new")).size, 0n);
    assert.equal((await statFusePath(fs, "/ref")).type, "directory");
  });
}

test("rounding up extends with zero bytes and preserves exact multiples", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", Uint8Array.of(1, 2, 3));
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.deepEqual(await run(["-s%2", "file"], fs), { exitCode: 0, stdout: "", stderr: "" });
    assert.deepEqual(await readFuseFile(fs, "/file"), Uint8Array.of(1, 2, 3, 0));
  }
});

test("exact signed arithmetic can clamp huge negative sizes without allocating", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", Uint8Array.of(1));
  assert.equal((await run(["-s-9223372036854775808", "file"], fs)).exitCode, 0);
  assert.equal((await statFusePath(fs, "/file")).size, 0n);
  const result = await run(["-s9007199254740992", "file"], fs);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /File too large/u);
});

test("large safe-integer lengths reach truncate without buffering or file reads", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", Uint8Array.of(1));
  const lengths: bigint[] = [];
  const host = wrapped(fs, {
    async read() { throw new Error("unexpected read"); },
    async write() { throw new Error("unexpected write"); },
    async setattr(ino, changes, fh, options) { lengths.push(changes.size!); return fs.getattr(ino, fh, options); },
  });
  assert.equal((await run(["-s9007199254740991", "file"], host)).exitCode, 0);
  assert.deepEqual(lengths, [BigInt(Number.MAX_SAFE_INTEGER)]);
});

test("read-only, mounted capability denial and missing truncate method fail honestly", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", Uint8Array.of(1));
  for (const host of [
    wrapped(fs, { async open() { throw new FsError("EROFS"); }, async create() { throw new FsError("EROFS"); } }),
    wrapped(fs, { setattr: undefined }),
  ]) {
    assert.equal((await run(["-s0", "file", "new"], host)).exitCode, 1);
    assert.equal((await statFusePath(fs, "/file")).size, 1n);
    await assert.rejects(statFusePath(fs, "/new"), { code: "ENOENT" });
  }
});

test("missing block metadata is unnecessary when no-create skips all operands", async () => {
  assert.deepEqual(await run(["-cos1", "missing"]), { exitCode: 0, stderr: "", stdout: "" });
});

test("reference -s arithmetic supports every mode independent of destination length", async () => {
  for (const [size, length] of [["+2", 7], ["-8", 0], ["<3", 3], [">8", 8], ["/3", 3], ["%3", 6]] as const) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/ref", new Uint8Array(5));
    await writeFuseFile(fs, "/file", new Uint8Array(10));
    assert.equal((await run(["-rref", "-s", size, "file"], fs)).exitCode, 0);
    assert.equal((await statFusePath(fs, "/file")).size, BigInt(length));
  }
});

test("no-create dangling symlink and loops retain namespace and fail appropriately", async () => {
  const fs = createMemoryFuseFileSystem();
  await symlinkFusePath(fs, "absent", "/dangling");
  await symlinkFusePath(fs, "loop", "/loop");
  assert.equal((await run(["-cs0", "dangling"], fs)).exitCode, 0);
  await assert.rejects(statFusePath(fs, "/absent"), { code: "ENOENT" });
  assert.equal((await statFusePath(fs, "/dangling", { followFinal: false })).type, "symlink");
  assert.match((await run(["-cs0", "loop"], fs)).stderr, /Too many levels of symbolic links/u);
});

test("failure before creation neither swallows errors nor prevents later operands", async () => {
  const fs = createMemoryFuseFileSystem();
  const host = wrapped(fs, { async lookup(parent, name, options) {
    if (new TextDecoder().decode(name) === "denied") throw new FsError("EACCES");
    return fs.lookup(parent, name, options);
  } });
  const result = await run(["-s2", "denied", "file"], host);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "truncate: cannot open 'denied' for writing: Permission denied\n");
  assert.equal((await statFusePath(fs, "/file")).size, 2n);
});

test("cancellation during block-size work prevents truncation and later operands", async () => {
  const fs = withoutBlockMetadata(createMemoryFuseFileSystem()), controller = new AbortController();
  await writeFuseFile(fs, "/file", Uint8Array.of(1));
  await assert.rejects(run(["-os2", "file", "later"], fs, { ioBlockSize() {
    controller.abort(new Error("block-size cancelled"));
    return 512n;
  } }, { signal: controller.signal }), /block-size cancelled/u);
  assert.equal((await statFusePath(fs, "/file")).size, 1n);
  await assert.rejects(statFusePath(fs, "/later"), { code: "ENOENT" });
});

test("non-regular references require real seek-end semantics, not a stat-size guess", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/directory");
  const missing = await run(["-rdirectory", "file"], wrapped(fs, { seekEnd: undefined }));
  assert.equal(missing.exitCode, 1);
  assert.match(missing.stderr, /cannot get the size of 'directory'.*Operation not supported/u);
  await assert.rejects(statFusePath(fs, "/file"), { code: "ENOENT" });
  const result = await run(["-rdirectory", "file"], fs, { seekEnd(path, stat, context) {
    assert.equal(path, "/directory");
    assert.equal(stat.type, "directory");
    assert.equal(context.fs, fs);
    return 64n;
  } });
  assert.equal(result.exitCode, 0);
  assert.equal((await statFusePath(fs, "/file")).size, 64n);
});

test("seek-end failures retain path and errno instead of swallowing host failures", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/directory");
  const result = await run(["-rdirectory", "file"], fs, { seekEnd() { throw new FsError("EACCES"); } });
  assert.equal(result.stderr, "truncate: cannot get the size of 'directory': Permission denied\n");
});

test("provider-reported ioBlockSize supplies -o without a command callback", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", Uint8Array.of(1));
  const host = wrapped(fs, { async getattr(...args) { return { ...await fs.getattr(...args), ioBlockSize: 512n }; } });
  assert.equal((await run(["-os2", "file"], host)).exitCode, 0);
  assert.equal((await statFusePath(fs, "/file")).size, 1024n);
});

test("block-size provider failures retain operand and errno", async () => {
  const fs = withoutBlockMetadata(createMemoryFuseFileSystem());
  await writeFuseFile(fs, "/file", Uint8Array.of(1));
  const result = await run(["-os1", "file"], fs, { ioBlockSize() { throw new FsError("EACCES"); } });
  assert.equal(result.stderr, "truncate: cannot get the I/O block size of 'file': Permission denied\n");
});

test("canonical block-size metadata is authoritative over the legacy fallback", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", Uint8Array.of(1));
  const host = wrapped(fs, { async getattr(...args) { return { ...await fs.getattr(...args), ioBlockSize: 512n }; } });
  assert.equal((await run(["-os2", "file"], host, { ioBlockSize() { throw new Error("fallback must not override canonical metadata"); } })).exitCode, 0);
  assert.equal((await statFusePath(fs, "/file")).size, 1024n);
});

test("abort observed during a completed truncate still escapes instead of reporting success", async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  await writeFuseFile(fs, "/file", Uint8Array.of(1, 2));
  const host = wrapped(fs, { async setattr(ino, changes, fh, options) {
    const stat = await fs.setattr!(ino, changes, fh, options);
    controller.abort(new Error("truncate completed then aborted"));
    return stat;
  } });
  await assert.rejects(run(["-s1", "file"], host, {}, { signal: controller.signal }), /truncate completed then aborted/u);
  assert.equal((await statFusePath(fs, "/file")).size, 1n);
});

test("abort during an ENOENT no-create probe is not silently successful", async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const host = wrapped(fs, { async lookup() {
    controller.abort(new Error("no-create probe aborted"));
    throw new FsError("ENOENT");
  } });
  await assert.rejects(run(["-cs1", "missing"], host, {}, { signal: controller.signal }), /no-create probe aborted/u);
});

test("truncate mutates the opened inode after its pathname is replaced", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new Uint8Array(8));
  const core = fs;
  const host = wrapped(core, { async open(...args) {
    const handle = await core.open(...args);
    await renameFusePath(fs, "/file", "/opened");
    await writeFuseFile(fs, "/file", Uint8Array.of(7, 8, 9));
    return handle;
  } });
  const result = await run(["-s2", "/file"], host);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await statFusePath(fs, "/opened")).size, 2n);
  assert.deepEqual(await readFuseFile(fs, "/file"), Uint8Array.of(7, 8, 9));
});

test("truncate sends exact offsets above the number range to retained setattr", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", Uint8Array.of(1));
  let size: bigint | undefined;
  const host = wrapped(fs, { async setattr(ino, changes, fh, options) {
    size = changes.size;
    return fs.getattr(ino, fh, options);
  } });
  const result = await run(["-s9007199254740993", "/file"], host);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(size, 9007199254740993n);
});
