import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "safe-bash-contracts";
import { createMemoryFileSystem } from "@poe-code/safe-fs";
import { run, withoutBlockMetadata, wrapped } from "./fixtures.js";

for (const [size, expected] of [["2", 1024], ["+2", 1029], ["-2", 0], ["<2", 5], [">2", 1024], ["/2", 0], ["%2", 1024], ["0", 0]] as const) {
  test(`block units ${size} are scaled before relative arithmetic`, async () => {
    const fs = withoutBlockMetadata(createMemoryFileSystem());
    await fs.writeFile("/file", new Uint8Array(5));
    assert.equal((await run(["-os", size, "file"], fs.fuse!, { ioBlockSize: () => 512n })).exitCode, 0);
    assert.equal((await fs.stat("/file")).size, expected);
  });
}

for (const size of [0, -1, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
  test(`invalid block size ${size} never changes existing contents`, async () => {
    const fs = withoutBlockMetadata(createMemoryFileSystem());
    await fs.writeFile("/file", Uint8Array.of(255));
    assert.equal((await run(["-os1", "file"], fs.fuse!, { ioBlockSize: () => size as unknown as bigint })).exitCode, 1);
    assert.deepEqual(await fs.readFile("/file"), Uint8Array.of(255));
  });
}

test("block multiplication and relative extension overflow keep per-file effects", async () => {
  const fs = withoutBlockMetadata(createMemoryFileSystem());
  assert.equal((await run(["-os9223372036854775807", "first", "second"], fs.fuse!, { ioBlockSize: () => 2n })).stderr,
    "truncate: overflow in 9223372036854775807 * 2 byte blocks for file 'first'\ntruncate: overflow in 9223372036854775807 * 2 byte blocks for file 'second'\n");
  assert.equal((await fs.stat("/first")).size, 0);
  assert.equal((await fs.stat("/second")).size, 0);
  await fs.writeFile("/file", Uint8Array.of(1));
  assert.equal((await run(["-s+9223372036854775807", "file"], fs.fuse!)).stderr, "truncate: overflow extending size of file 'file'\n");
  assert.equal((await fs.stat("/file")).size, 1);
});

test("exact signed arithmetic can clamp huge negative sizes without allocating", async () => {
  const fs = createMemoryFileSystem();
  await fs.writeFile("/file", Uint8Array.of(1));
  assert.equal((await run(["-s-9223372036854775808", "file"], fs.fuse!)).exitCode, 0);
  assert.equal((await fs.stat("/file")).size, 0);
  const result = await run(["-s9007199254740992", "file"], fs.fuse!);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /File too large/u);
});

test("large safe-integer lengths reach truncate without buffering or file reads", async () => {
  const fs = createMemoryFileSystem();
  await fs.writeFile("/file", Uint8Array.of(1));
  const lengths: bigint[] = [];
  const host = wrapped(fs.fuse!, {
    async read() { throw new Error("unexpected read"); },
    async write() { throw new Error("unexpected write"); },
    async setattr(ino, changes, fh, options) { lengths.push(changes.size!); return fs.fuse!.getattr(ino, fh, options); },
  });
  assert.equal((await run(["-s9007199254740991", "file"], host)).exitCode, 0);
  assert.deepEqual(lengths, [BigInt(Number.MAX_SAFE_INTEGER)]);
});

test("read-only, mounted capability denial and missing truncate method fail honestly", async () => {
  const fs = createMemoryFileSystem();
  await fs.writeFile("/file", Uint8Array.of(1));
  for (const host of [
    wrapped(fs.fuse!, { async open() { throw new FsError("EROFS"); }, async create() { throw new FsError("EROFS"); } }),
    wrapped(fs.fuse!, { setattr: undefined }),
  ]) {
    assert.equal((await run(["-s0", "file", "new"], host)).exitCode, 1);
    assert.equal((await fs.stat("/file")).size, 1);
    await assert.rejects(fs.stat("/new"), { code: "ENOENT" });
  }
});

test("missing block metadata is unnecessary when no-create skips all operands", async () => {
  assert.deepEqual(await run(["-cos1", "missing"]), { exitCode: 0, stderr: "", stdout: "" });
});

test("reference -s arithmetic supports every mode independent of destination length", async () => {
  for (const [size, length] of [["+2", 7], ["-8", 0], ["<3", 3], [">8", 8], ["/3", 3], ["%3", 6]] as const) {
    const fs = createMemoryFileSystem();
    await fs.writeFile("/ref", new Uint8Array(5));
    await fs.writeFile("/file", new Uint8Array(10));
    assert.equal((await run(["-rref", "-s", size, "file"], fs.fuse!)).exitCode, 0);
    assert.equal((await fs.stat("/file")).size, length);
  }
});

test("no-create dangling symlink and loops retain namespace and fail appropriately", async () => {
  const fs = createMemoryFileSystem();
  await fs.symlink!("absent", "/dangling");
  await fs.symlink!("loop", "/loop");
  assert.equal((await run(["-cs0", "dangling"], fs.fuse!)).exitCode, 0);
  await assert.rejects(fs.stat("/absent"), { code: "ENOENT" });
  assert.equal((await fs.lstat("/dangling")).type, "symlink");
  assert.match((await run(["-cs0", "loop"], fs.fuse!)).stderr, /Too many levels of symbolic links/u);
});

test("failure before creation neither swallows errors nor prevents later operands", async () => {
  const fs = createMemoryFileSystem();
  const host = wrapped(fs.fuse!, { async lookup(parent, name, options) {
    if (new TextDecoder().decode(name) === "denied") throw new FsError("EACCES");
    return fs.fuse!.lookup(parent, name, options);
  } });
  const result = await run(["-s2", "denied", "file"], host);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "truncate: cannot open 'denied' for writing: Permission denied\n");
  assert.equal((await fs.stat("/file")).size, 2);
});

test("cancellation during block-size work prevents truncation and later operands", async () => {
  const fs = withoutBlockMetadata(createMemoryFileSystem()), controller = new AbortController();
  await fs.writeFile("/file", Uint8Array.of(1));
  await assert.rejects(run(["-os2", "file", "later"], fs.fuse!, { ioBlockSize() {
    controller.abort(new Error("block-size cancelled"));
    return 512n;
  } }, { signal: controller.signal }), /block-size cancelled/u);
  assert.equal((await fs.stat("/file")).size, 1);
  await assert.rejects(fs.stat("/later"), { code: "ENOENT" });
});

test("non-regular references require real seek-end semantics, not a stat-size guess", async () => {
  const fs = createMemoryFileSystem();
  await fs.mkdir("/directory");
  const missing = await run(["-rdirectory", "file"], fs.fuse!);
  assert.equal(missing.exitCode, 1);
  assert.match(missing.stderr, /cannot get the size of 'directory'.*Operation not supported/u);
  await assert.rejects(fs.stat("/file"), { code: "ENOENT" });
  const result = await run(["-rdirectory", "file"], fs.fuse!, { seekEnd(path, stat, context) {
    assert.equal(path, "/directory");
    assert.equal(stat.type, "directory");
    assert.equal(context.fs, fs.fuse!);
    return 64n;
  } });
  assert.equal(result.exitCode, 0);
  assert.equal((await fs.stat("/file")).size, 64);
});

test("seek-end failures retain path and errno instead of swallowing host failures", async () => {
  const fs = createMemoryFileSystem();
  await fs.mkdir("/directory");
  const result = await run(["-rdirectory", "file"], fs.fuse!, { seekEnd() { throw new FsError("EACCES"); } });
  assert.equal(result.stderr, "truncate: cannot get the size of 'directory': Permission denied\n");
});

test("provider-reported ioBlockSize supplies -o without a command callback", async () => {
  const fs = createMemoryFileSystem();
  await fs.writeFile("/file", Uint8Array.of(1));
  const host = wrapped(fs.fuse!, { async getattr(...args) { return { ...await fs.fuse!.getattr(...args), ioBlockSize: 512n }; } });
  assert.equal((await run(["-os2", "file"], host)).exitCode, 0);
  assert.equal((await fs.stat("/file")).size, 1024);
});

test("block-size provider failures retain operand and errno", async () => {
  const fs = withoutBlockMetadata(createMemoryFileSystem());
  await fs.writeFile("/file", Uint8Array.of(1));
  const result = await run(["-os1", "file"], fs.fuse!, { ioBlockSize() { throw new FsError("EACCES"); } });
  assert.equal(result.stderr, "truncate: cannot get the I/O block size of 'file': Permission denied\n");
});

test("canonical block-size metadata is authoritative over the legacy fallback", async () => {
  const fs = createMemoryFileSystem();
  await fs.writeFile("/file", Uint8Array.of(1));
  const host = wrapped(fs.fuse!, { async getattr(...args) { return { ...await fs.fuse!.getattr(...args), ioBlockSize: 512n }; } });
  assert.equal((await run(["-os2", "file"], host, { ioBlockSize() { throw new Error("fallback must not override canonical metadata"); } })).exitCode, 0);
  assert.equal((await fs.stat("/file")).size, 1024);
});

test("abort observed during a completed truncate still escapes instead of reporting success", async () => {
  const fs = createMemoryFileSystem(), controller = new AbortController();
  await fs.writeFile("/file", Uint8Array.of(1, 2));
  const host = wrapped(fs.fuse!, { async setattr(ino, changes, fh, options) {
    const stat = await fs.fuse!.setattr!(ino, changes, fh, options);
    controller.abort(new Error("truncate completed then aborted"));
    return stat;
  } });
  await assert.rejects(run(["-s1", "file"], host, {}, { signal: controller.signal }), /truncate completed then aborted/u);
  assert.equal((await fs.stat("/file")).size, 1);
});

test("abort during an ENOENT no-create probe is not silently successful", async () => {
  const fs = createMemoryFileSystem(), controller = new AbortController();
  const host = wrapped(fs.fuse!, { async lookup() {
    controller.abort(new Error("no-create probe aborted"));
    throw new FsError("ENOENT");
  } });
  await assert.rejects(run(["-cs1", "missing"], host, {}, { signal: controller.signal }), /no-create probe aborted/u);
});

test("truncate mutates the opened inode after its pathname is replaced", async () => {
  const fs = createMemoryFileSystem();
  await fs.writeFile("/file", new Uint8Array(8));
  const core = fs.fuse!;
  const host = wrapped(core, { async open(...args) {
    const handle = await core.open(...args);
    await fs.rename("/file", "/opened");
    await fs.writeFile("/file", Uint8Array.of(7, 8, 9));
    return handle;
  } });
  const result = await run(["-s2", "/file"], host);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await fs.stat("/opened")).size, 2);
  assert.deepEqual(await fs.readFile("/file"), Uint8Array.of(7, 8, 9));
});

test("truncate sends exact offsets above the number range to retained setattr", async () => {
  const fs = createMemoryFileSystem();
  await fs.writeFile("/file", Uint8Array.of(1));
  let size: bigint | undefined;
  const host = wrapped(fs.fuse!, { async setattr(ino, changes, fh, options) {
    size = changes.size;
    return fs.fuse!.getattr(ino, fh, options);
  } });
  const result = await run(["-s9007199254740993", "/file"], host);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(size, 9007199254740993n);
});
