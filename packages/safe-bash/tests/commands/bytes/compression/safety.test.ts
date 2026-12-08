import { strict as assert } from "node:assert";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { FsError } from "../../../../src/contracts/index.js";
import { createMemoryFileSystem } from "../../../../src/fs/memory/index.js";
import { binary, helloMember, run, wrap } from "./helpers.js";

test("existing destination is never truncated without force", async () => {
  const fs = createMemoryFileSystem();
  await fs.writeFile("/input", binary);
  await fs.writeFile("/input.gz", Buffer.from("existing"));
  const result = await run("gzip", ["input"], undefined, { fs });
  assert.equal(result.exitCode, 1);
  assert.equal(Buffer.from(await fs.readFile("/input.gz")).toString(), "existing");
  assert.deepEqual(await fs.readFile("/input"), binary);
  assert.equal((await fs.readdir("/")).length, 2);
});

test("force atomically replaces a validated target", async () => {
  const fs = createMemoryFileSystem();
  await fs.writeFile("/input", binary);
  await fs.writeFile("/input.gz", Buffer.from("existing"));
  const result = await run("gzip", ["--force", "--keep", "input"], undefined, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(gunzipSync(await fs.readFile("/input.gz")), Buffer.from(binary));
});

test("bad CRC under force preserves both input and existing target", async () => {
  const fs = createMemoryFileSystem();
  const corrupt = Buffer.from(helloMember);
  corrupt[corrupt.length - 8] = 0;
  await fs.writeFile("/input.gz", corrupt);
  await fs.writeFile("/input", binary);
  const result = await run("gunzip", ["-f", "input.gz"], undefined, { fs });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(await fs.readFile("/input"), binary);
  assert.deepEqual(await fs.readFile("/input.gz"), new Uint8Array(corrupt));
  assert.equal((await fs.readdir("/")).length, 2);
});

for (const alias of ["symlink", "hardlink"]) {
  test(`force refuses destination ${alias} aliases`, async () => {
    const fs = createMemoryFileSystem();
    await fs.writeFile("/input", binary);
    if (alias === "symlink") await fs.symlink("/input", "/input.gz");
    else await fs.link("/input", "/input.gz");
    const result = await run("gzip", ["-f", "input"], undefined, { fs });
    assert.equal(result.exitCode, 1);
    assert.deepEqual(await fs.readFile("/input"), binary);
    assert.equal((await fs.readdir("/")).length, 2);
  });
}

test("source symlinks and directories are rejected without output", async () => {
  const fs = createMemoryFileSystem();
  await fs.writeFile("/actual", binary);
  await fs.symlink("/actual", "/input");
  for (const operand of ["input", "/", "missing", ""]) {
    assert.equal((await run("gzip", [operand], undefined, { fs })).exitCode, 1);
  }
  assert.equal((await fs.readdir("/")).length, 2);
});

test("multioperand destination/source aliases fail before mutation", async () => {
  const fs = createMemoryFileSystem();
  await fs.writeFile("/input", binary);
  await fs.writeFile("/input.gz", helloMember);
  const result = await run("gzip", ["-f", "input", "input.gz"], undefined, { fs });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(await fs.readFile("/input"), binary);
  assert.deepEqual(await fs.readFile("/input.gz"), new Uint8Array(helloMember));
});

test("publication producer failure keeps source and leaves no partial target", async () => {
  const memory = createMemoryFileSystem();
  await memory.writeFile("/input", binary);
  const fs = wrap(memory, { async publish(parent, name, source, options) {
    return memory.fuse!.publish!(parent, name, { async *[Symbol.asyncIterator]() {
      for await (const chunk of source) { yield chunk; throw new FsError("EIO"); }
    } }, options);
  } });
  assert.equal((await run("gzip", ["input"], undefined, { fs })).exitCode, 1);
  assert.deepEqual(await memory.readFile("/input"), binary);
  assert.deepEqual((await memory.readdir("/")).map(entry => entry.name), ["input"]);
});

test("exclusive publication never deletes a concurrently created target", async () => {
  const memory = createMemoryFileSystem();
  await memory.writeFile("/input", binary);
  const fs = wrap(memory, { async publish(...args) {
    assert.equal(args[3].expected, null);
    await memory.writeFile("/input.gz", Buffer.from("concurrent"));
    return memory.fuse!.publish!(...args);
  } });
  assert.equal((await run("gzip", ["input"], undefined, { fs })).exitCode, 1);
  assert.deepEqual(await memory.readFile("/input"), binary);
  assert.equal(Buffer.from(await memory.readFile("/input.gz")).toString(), "concurrent");
});

test("failed forced publication preserves previous destination and source", async () => {
  const memory = createMemoryFileSystem();
  await memory.writeFile("/input", binary);
  await memory.writeFile("/input.gz", Buffer.from("existing"));
  const fs = wrap(memory, { async publish() { throw new FsError("EIO"); } });
  assert.equal((await run("gzip", ["-f", "input"], undefined, { fs })).exitCode, 1);
  assert.deepEqual(await memory.readFile("/input"), binary);
  assert.equal(Buffer.from(await memory.readFile("/input.gz")).toString(), "existing");
});

test("missing native publication refuses absent and existing targets before reading", async () => {
  const memory = createMemoryFileSystem();
  await memory.writeFile("/input", binary);
  const fs = wrap(memory, { publish: undefined, async read() { assert.fail("source consumed"); } });
  for (const args of [["-k", "input"], ["-f", "input"]]) {
    const result = await run("gzip", args, undefined, { fs });
    assert.equal(result.exitCode, 1); assert.match(result.stderr, /ENOTSUP/);
  }
  assert.deepEqual(await memory.readFile("/input"), binary);
});

test("native read failure never retries an unbounded facade", async () => {
  const memory = createMemoryFileSystem();
  await memory.writeFile("/input", binary);
  const fs = wrap(memory, { async open() { throw new FsError("ENOTSUP"); } });
  const result = await run("gzip", ["input"], undefined, { fs });
  assert.equal(result.exitCode, 1); assert.match(result.stderr, /ENOTSUP/);
  assert.equal((await memory.readdir("/")).length, 1);
});

test("source replacement during encoding is not published or deleted", async () => {
  const memory = createMemoryFileSystem();
  await memory.writeFile("/input", binary);
  let replaced = false;
  const fs = wrap(memory, { async read(...args) {
    const bytes = await memory.fuse!.read(...args);
    if (!replaced) { replaced = true; await memory.rm("/input"); await memory.writeFile("/input", Buffer.from("replacement")); }
    return bytes;
  } });
  assert.equal((await run("gzip", ["input"], undefined, { fs })).exitCode, 1);
  assert.equal(Buffer.from(await memory.readFile("/input")).toString(), "replacement");
  assert.equal((await memory.readdir("/")).length, 1);
});

test("source mutation after publication is not deleted", async () => {
  const memory = createMemoryFileSystem();
  await memory.writeFile("/input", binary);
  const fs = wrap(memory, { async publish(...args) {
    const entry = await memory.fuse!.publish!(...args);
    await memory.writeFile("/input", Buffer.from("changed"));
    return entry;
  } });
  assert.equal((await run("gzip", ["input"], undefined, { fs })).exitCode, 1);
  assert.equal(Buffer.from(await memory.readFile("/input")).toString(), "changed");
  assert.equal((await memory.readdir("/")).length, 2);
});

for (const replacement of ["file", "directory"]) test(`failed native publication preserves a foreign ${replacement}`, async () => {
  const memory = createMemoryFileSystem();
  await memory.writeFile("/input", binary);
  const fs = wrap(memory, { async publish(parent, name, source, options) {
    return memory.fuse!.publish!(parent, name, { async *[Symbol.asyncIterator]() {
      for await (const chunk of source) {
        yield chunk;
        if (replacement === "directory") await memory.mkdir("/input.gz");
        else await memory.writeFile("/input.gz", Buffer.from("foreign"));
        throw new FsError("EIO");
      }
    } }, options);
  } });
  assert.equal((await run("gzip", ["input"], undefined, { fs })).exitCode, 1);
  assert.deepEqual(await memory.readFile("/input"), binary);
  assert.equal((await memory.stat("/input.gz")).type, replacement);
  if (replacement === "file") assert.equal(Buffer.from(await memory.readFile("/input.gz")).toString(), "foreign");
});
