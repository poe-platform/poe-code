import { readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, createReadOnlyFuseFileSystem } from "@poe-code/safe-fs";
import { scopeFuseFileSystem } from "@poe-code/safe-fs/core";
import { FsError } from "safe-bash-contracts";
import { run } from "./test-helpers.js";

for (const [command, args, source, destination, mode] of [
  ["gzip", ["a"], "/a", "/a.gz", 0o644],
  ["gunzip", ["a.gz"], "/a.gz", "/a", 0o644],
  ["gzip", ["-k", "a"], "/a", "/a.gz", 0o755],
] as const) {
  for (const creationMask of [0o022, 0o077]) {
    test(`${command} ${args.join(" ")} preserves ${mode.toString(8)} permissions with umask ${creationMask.toString(8)}`, async () => {
      const memory = createMemoryFuseFileSystem();
      const content = Buffer.from("x\n");
      await writeFuseFile(memory, source, command === "gunzip" ? gzipSync(content) : content, { mode });
      const signal = new AbortController().signal;
      const fs = scopeFuseFileSystem(memory, () => {}, signal, { creationMask });
      const result = await run(command, args, undefined, { fs, signal });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal((await statFusePath(memory, destination)).mode! & 0o7777, mode);
      if (command === "gunzip") assert.deepEqual(Buffer.from(await readFuseFile(memory, destination)), content);
      if (args[0] === "-k") {
        assert.equal((await statFusePath(memory, source)).mode! & 0o7777, mode);
        assert.deepEqual(Buffer.from(await readFuseFile(memory, source)), content);
      } else await assert.rejects(statFusePath(memory, source), { code: "ENOENT" });
    });
  }
}

test("gzip retains the source and existing destination when guarded mode publication fails", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", Buffer.from("x\n"), { mode: 0o644 });
  await writeFuseFile(fs, "/a.gz", Buffer.from("existing"), { mode: 0o600 });
  const native = fs;
  native.publish = async (_parent, _name, _source, options) => {
    assert.equal(options.mode, 0o644);
    throw new FsError("EPERM");
  };
  const result = await run("gzip", ["-f", "a"], undefined, { fs: fs });
  assert.equal(result.exitCode, 1);
  assert.equal(Buffer.from(await readFuseFile(fs, "/a")).toString(), "x\n");
  assert.equal((await statFusePath(fs, "/a")).mode! & 0o7777, 0o644);
  assert.equal(Buffer.from(await readFuseFile(fs, "/a.gz")).toString(), "existing");
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["a", "a.gz"]);
});

for (const permissions of [false, undefined]) {
  test(`gzip publication respects native permission authority ${String(permissions)}`, async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/a", Buffer.from("payload"));
    const fs = memory, getattr = fs.getattr.bind(fs), access = fs.access.bind(fs), publish = fs.publish!.bind(fs);
    fs.getattr = async (ino, fh, options) => {
      const attr = await getattr(ino, fh, options);
      if (ino !== fs.root) return attr;
      const { permissions: ignored, ...metadata } = attr;
      return permissions === false ? { ...metadata, permissions } : metadata;
    };
    let permissionChecks = 0, publications = 0;
    fs.access = async (ino, mask, options) => {
      if (ino === fs.root && mask === 3) { permissionChecks++; throw new FsError("ENOTSUP"); }
      await access(ino, mask, options);
    };
    fs.publish = async (...args) => {
      publications++;
      assert.equal(args[3].mode, undefined);
      return publish(...args);
    };
    const result = await run("gzip", ["-k", "a"], undefined, { fs });
    assert.equal(result.exitCode, permissions === false ? 0 : 1, result.stderr);
    assert.equal(permissionChecks, permissions === false ? 0 : 1);
    assert.equal(publications, permissions === false ? 1 : 0);
    assert.equal(Buffer.from(await readFuseFile(memory, "/a")).toString(), "payload");
    if (permissions === false) assert.ok((await statFusePath(memory, "/a.gz")).size > 0);
    else await assert.rejects(statFusePath(memory, "/a.gz"), { code: "ENOENT" });
  });
}

for (const args of [["a"], ["-k", "a"]]) test(`gzip ${args.join(" ")} refuses readonly native publication before acquiring source bytes`, async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/a", Buffer.from("payload"));
  const fs = createReadOnlyFuseFileSystem(memory);
  let reads = 0;
  fs.read = async () => { reads++; assert.fail("readonly output must be rejected before source reads"); };
  const result = await run("gzip", args, undefined, { fs });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /EROFS/u);
  assert.equal(reads, 0);
  await assert.rejects(statFusePath(memory, "/a.gz"), { code: "ENOENT" });
});

test("gzip checks source directory write and search permission before removal capability", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/input", Buffer.from("payload"));
  const fs = { ...memory }, getattr = fs.getattr.bind(fs), access = fs.access.bind(fs);
  fs.getattr = async (...args) => ({ ...await getattr(...args), conditionalRemoval: false });
  let checks = 0;
  fs.access = async (ino, mask, options) => {
    if (mask === 3) { checks++; throw new FsError("EACCES", { path: "/" }); }
    return access(ino, mask, options);
  };
  fs.read = async () => { assert.fail("source permission denial must precede reads"); };
  fs.publish = async () => { assert.fail("source permission denial must precede publication"); };
  const result = await run("gzip", ["input"], undefined, { fs });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /EACCES/u);
  assert.equal(checks, 1);
  assert.deepEqual(await readFuseFile(memory, "/input"), new TextEncoder().encode("payload"));
  await assert.rejects(statFusePath(memory, "/input.gz"), { code: "ENOENT" });
});

test("gzip refuses a provider without atomic publication admission before reading", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/a", Buffer.from("payload"));
  const fs = memory, getattr = fs.getattr.bind(fs);
  fs.getattr = async (...args) => {
    const { atomicPublication: ignored, ...attr } = await getattr(...args);
    return attr;
  };
  fs.read = async () => { assert.fail("publication admission must precede source reads"); };
  fs.publish = async () => { assert.fail("publication must require native atomic admission"); };
  const result = await run("gzip", ["-k", "a"], undefined, { fs });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /atomic publication unavailable/u);
  await assert.rejects(statFusePath(memory, "/a.gz"), { code: "ENOENT" });
});

for (const conditionalRemoval of [false, undefined]) for (const keep of [false, true]) {
  test(`gzip requires positive source removal admission unless keeping input: removal=${conditionalRemoval}, keep=${keep}`, async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/input", Buffer.from("source"));
    await writeFuseFile(memory, "/input.gz", Buffer.from("previous"));
    const fs = memory, getattr = fs.getattr.bind(fs), read = fs.read.bind(fs);
    let reads = 0;
    fs.getattr = async (...args) => {
      const { conditionalRemoval: ignored, ...attr } = await getattr(...args);
      return conditionalRemoval === undefined ? attr : { ...attr, conditionalRemoval };
    };
    fs.read = async (...args) => { reads++; return read(...args); };
    const result = await run("gzip", ["-f", ...keep ? ["-k"] : [], "input"], undefined, { fs });
    assert.equal(result.exitCode, keep ? 0 : 1, result.stderr);
    if (!keep) {
      assert.match(result.stderr, /conditional source removal unavailable/u);
      assert.equal(reads, 0);
      assert.deepEqual(await readFuseFile(memory, "/input.gz"), new TextEncoder().encode("previous"));
    } else assert.ok(reads > 0);
    assert.deepEqual(await readFuseFile(memory, "/input"), new TextEncoder().encode("source"));
  });
}
