import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { chunks, emptyMember, helloMember, run } from "./test-helpers.js";

// GNU gzip 1.12, LC_ALL=C, TZ=UTC; input is "hello\n" unless specified.
test("verbose compression keeps stdout binary and reports the deflate ratio on stderr", async () => {
  for (const flag of ["-v", "--verbose", "-qv"]) {
    const result = await run("gzip", [flag], chunks(Buffer.from("hello\n")));
    assert.equal(result.exitCode, 0);
    assert.deepEqual(gunzipSync(result.stdout), Buffer.from("hello\n"));
    assert.equal(result.stderr, "-33.3%\n");
  }
  assert.equal((await run("gzip", ["-v"])).stderr, "  0.0%\n");
  assert.equal((await run("gzip", ["-vq"])).stderr, "");
});

test("verbose file compression reports publication and preserves keep semantics", async () => {
  for (const keep of [false, true]) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/f", Buffer.from("hello\n"));
    const result = await run("gzip", [keep ? "-kv" : "-v", "f"], undefined, { fs });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout.length, 0);
    assert.equal(result.stderr, `f:\t-33.3% -- ${keep ? "created" : "replaced with"} f.gz\n`);
    assert.deepEqual(gunzipSync(await readFuseFile(fs, "/f.gz")), Buffer.from("hello\n"));
    if (keep) assert.equal(Buffer.from(await readFuseFile(fs, "/f")).toString(), "hello\n");
    else await assert.rejects(statFusePath(fs, "/f"), { code: "ENOENT" });
  }
});

test("gunzip and zcat report named stdout results and successful integrity checks", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/f.gz", helloMember);
  for (const name of ["gunzip", "zcat"]) {
    const result = await run(name, ["-vc", "f.gz"], undefined, { fs });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout.toString(), "hello\n");
    assert.equal(result.stderr, "f.gz:\t-33.3% -- replaced with stdout\n");
  }
  const checked = await run("gzip", ["-tv", "f.gz"], undefined, { fs });
  assert.equal(checked.exitCode, 0);
  assert.equal(checked.stdout.length, 0);
  assert.equal(checked.stderr, "f.gz:\t OK\n");
  assert.equal((await run("gunzip", ["-v"], chunks(helloMember))).stderr, "");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/f.gz")), helloMember);
});

const header = "method  crc     date  time           compressed        uncompressed  ratio uncompressed_name\n";

test("verbose listing reads CRC and timestamp across single-byte chunks", async () => {
  const member = Buffer.from(helloMember);
  member.writeUInt32LE(1234567890, 4);
  const result = await run("gzip", ["-lv"], chunks(...Array.from(member, byte => Uint8Array.of(byte))));
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout.toString(), header + "defla 363a3020 Feb 13 23:31                  26                   6 -33.3% stdout\n");
  const quiet = await run("gzip", ["-lvq"], chunks(member));
  assert.equal(quiet.stdout.toString(), "                 26                   6 -33.3% stdout\n");
});

test("verbose listing uses file time by default, stored time with -N, and aligned totals", async () => {
  const fs = createMemoryFuseFileSystem();
  const member = Buffer.from(helloMember);
  member.writeUInt32LE(1234567890, 4);
  await writeFuseFile(fs, "/f.gz", member);
  await writeFuseFile(fs, "/empty.gz", emptyMember);
  for (const file of ["/f.gz", "/empty.gz"]) await setattrFusePath(fs, file, { mtimeNs: 1735689600000000000n });
  const result = await run("gzip", ["-lv", "f.gz", "empty.gz"], undefined, { fs });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout.toString(), header
    + "defla 363a3020 Jan  1 00:00                  26                   6 -33.3% f\n"
    + "defla 00000000 Jan  1 00:00                  20                   0   0.0% empty\n"
    + "                                             46                   6 -366.7% (totals)\n");
  const restored = await run("gzip", ["-lvN", "f.gz"], undefined, { fs });
  assert.equal(restored.exitCode, 0, restored.stderr);
  assert.equal(restored.stdout.toString(), header + "defla 363a3020 Feb 13 23:31                  26                   6 -33.3% f\n");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/f.gz")), member);
});

test("verbose failure never reports success or replaces a corrupt source", async () => {
  const fs = createMemoryFuseFileSystem();
  const corrupt = Buffer.from(helloMember);
  corrupt[corrupt.length - 8]! ^= 1;
  await writeFuseFile(fs, "/f.gz", corrupt);
  const result = await run("gunzip", ["-v", "f.gz"], undefined, { fs });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout.length, 0);
  assert.ok(result.stderr.includes("CRC"));
  assert.ok(!result.stderr.includes("replaced") && !result.stderr.includes(" OK"));
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/f.gz")), corrupt);
  await assert.rejects(statFusePath(fs, "/f"), { code: "ENOENT" });
});
