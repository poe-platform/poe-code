import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { chunks, emptyMember, helloMember, run } from "./test-helpers.js";

const header = "         compressed        uncompressed  ratio uncompressed_name\n";
const hello = "                 26                   6 -33.3% f\n";

for (const flag of ["-l", "--list", "-dl", "-lt"]) {
  test(`gzip ${flag} lists sizes without changing files`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/f.gz", helloMember);
    await writeFuseFile(fs, "/f", Buffer.from("keep"));
    const result = await run("gzip", [flag, "f.gz"], undefined, { fs: fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout.toString(), header + hello);
    assert.deepEqual(await readFuseFile(fs, "/f.gz"), new Uint8Array(helloMember));
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/f")), "keep");
  });
}

test("gzip list handles fragmented stdin and suppresses headers with quiet", async () => {
  const result = await run("gzip", ["-ql"], chunks(...Array.from(helloMember, byte => Uint8Array.of(byte))));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.toString(), hello.replace(" f\n", " stdout\n"));
});

test("gzip list prints a single header and totals for multiple operands", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/f.gz", helloMember);
  await writeFuseFile(fs, "/empty.gz", emptyMember);
  const result = await run("gzip", ["-l", "f.gz", "empty.gz"], undefined, { fs: fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.toString(), header + hello
    + "                 20                   0   0.0% empty\n"
    + "                 46                   6 -366.7% (totals)\n");
});

test("gzip list omits totals when all operands are empty", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.gz", emptyMember);
  await writeFuseFile(fs, "/b.gz", emptyMember);
  const result = await run("gzip", ["-l", "a.gz", "b.gz"], undefined, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout.toString(), header
    + "                 20                   0   0.0% a\n"
    + "                 20                   0   0.0% b\n");
});

for (const flag of ["-l", "-ql"]) {
  test(`gzip ${flag} retains known totals when another requested operand is missing`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/f.gz", helloMember);
    for (const operands of [["f.gz", "missing.gz"], ["missing.gz", "f.gz"]]) {
      const result = await run("gzip", [flag, ...operands], undefined, { fs });
      assert.equal(result.exitCode, 1);
      assert.equal(result.stderr, "gzip: ENOENT: no such file or directory '/missing.gz'\n");
      assert.equal(result.stdout.toString(), flag === "-ql" ? hello : header + hello
        + "                 26                   6 -33.3% (totals)\n");
      assert.deepEqual(await readFuseFile(fs, "/f.gz"), new Uint8Array(helloMember));
    }
  });
}

test("gzip list rejects invalid and truncated input while continuing other operands", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/invalid.gz", Buffer.from("not gzip"));
  await writeFuseFile(fs, "/short.gz", helloMember.subarray(0, 12));
  await writeFuseFile(fs, "/f.gz", helloMember);
  const result = await run("gzip", ["-l", "invalid.gz", "short.gz", "f.gz"], undefined, { fs: fs });
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("not in gzip format"));
  assert.ok(result.stderr.includes("unexpected end of file"));
  assert.ok(result.stdout.toString().startsWith(header + hello));
  assert.deepEqual(await readFuseFile(fs, "/f.gz"), new Uint8Array(helloMember));
});

test("gzip list preserves operand spelling, suffix lookup, and custom suffixes", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/f.gz", helloMember);
  await writeFuseFile(fs, "/f.custom", helloMember);
  for (const [args, name] of [
    [["-l", "f"], "f"], [["-l", "./f.gz"], "./f"],
    [["-l", "/f.gz"], "/f"], [["-lS", ".custom", "f.custom"], "f"],
  ] as const) {
    const result = await run("gzip", args, undefined, { fs: fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.toString(), header + hello.replace(" f\n", ` ${name}\n`));
  }
});

test("gzip list uses trailer metadata without inflating concatenated members", async () => {
  const result = await run("gzip", ["-l"], chunks(helloMember, emptyMember));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.toString(), header + "                 46                   0   0.0% stdout\n");
});

test("gzip list yields while scanning a large optional header and preserves cancellation", async () => {
  const controller = new AbortController();
  const reason = new Error("stop listing");
  const fixed = Buffer.from(helloMember.subarray(0, 10));
  fixed[3] = 16;
  const member = Buffer.concat([fixed, Buffer.alloc(64 * 1024, 65), Buffer.from([0]), helloMember.subarray(10)]);
  const pending = run("gzip", ["-l"], chunks(member), { signal: controller.signal });
  const rejected = assert.rejects(pending, error => error === reason);
  const task = setImmediate(() => controller.abort(reason));
  try { await rejected; } finally { clearImmediate(task); }
});
