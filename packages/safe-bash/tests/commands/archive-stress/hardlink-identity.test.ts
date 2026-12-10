import { readFuseFile, writeFuseFile, readFuseDirectory, statFusePath, symlinkFusePath, readlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { FsError } from "@poe-code/safe-fs/runtime-core";
import { wrapped } from "../archive/helpers.js";
import { archive, digest, member } from "./fixtures.js";
import { absent, fixture, source, success, tar } from "./helpers.js";

const payload = Buffer.from([0, 255, 65, 10]);
const changed = Buffer.from([66, 0, 128]);
const limits = { maxEntryBytes: 4, maxTotalBytes: 4, maxMembers: 3 };

function hardlink(name: string, target: string): Buffer {
  const header = member({ name, type: "2", link: target });
  header.write("0000777\0", 100, 8, "ascii");
  header.write("1", 156, 1, "ascii");
  header.fill(32, 148, 156);
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
  assert.equal(header.length, 512);
  return header;
}

const chain = archive(member({ name: "a", data: payload }), hardlink("b", "a"), hardlink("c", "b"));

test("H01 plain/gzip backward hardlink chains preserve inode, nlink and write aliases", async () => {
  for (const gzip of [false, true]) {
    const fs = await fixture();
    const bytes = gzip ? gzipSync(chain) : chain;
    success(await tar(fs, [gzip ? "-xzf" : "-xf", "-", "-C", "/output"], { stdin: source(bytes) }, { limits }));
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["a", "b", "c"]);
    const original = await statFusePath(fs, "/output/a");
    assert.ok(original.identityDomain);
    assert.ok(typeof original.dev === "bigint" && original.dev >= 0n);
    assert.ok(typeof original.ino === "bigint" && original.ino >= 0n);
    for (const phase of ["initial", "write", "append"] as const) {
      if (phase === "write") await writeFuseFile(fs, "/output/b", changed);
      if (phase === "append") await writeFuseFile(fs, "/output/a", payload, { flag: "a" });
      for (const name of ["a", "b", "c"]) {
        const stat = await statFusePath(fs, `/output/${name}`, { followFinal: false });
        assert.equal(stat.type, "file");
        assert.equal(stat.nlink, 3n);
        assert.equal(stat.identityDomain, original.identityDomain);
        assert.equal(stat.dev, original.dev);
        assert.equal(stat.ino, original.ino);
        assert.ok(typeof stat.mode === "number");
        assert.equal(stat.mode & 0o777, 0o640);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, `/output/${name}`)), phase === "initial" ? payload : phase === "write" ? changed : Buffer.concat([changed, payload]));
      }
    }
    console.log(JSON.stringify({ gzip, fixtureSha256: digest(bytes), limits, nlink: 3, sameIdentityAndSharedWrites: true }));
  }
});

test("H02 missing hardlink method or native refusal explicitly rejects without copy fallback", async () => {
  for (const missingMethod of [true, false]) {
    const fs = await fixture();
    await writeFuseFile(fs, "/output/b", Buffer.from("keep"));
    let linkCalls = 0;
    const restricted = wrapped(fs, { link: missingMethod ? undefined : async () => { linkCalls++; throw new FsError("ENOTSUP"); } });
    const bytes = missingMethod ? chain : gzipSync(chain);
    const result = await tar(restricted, [missingMethod ? "-xf" : "-xzf", "-", "-C", "/output"], { stdin: source(bytes) }, { limits });
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, /hardlinks|not supported/);
    assert.equal(linkCalls, missingMethod ? 0 : 1);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/output/a")), payload);
    assert.equal((await statFusePath(fs, "/output/a")).nlink, 1n);
    assert.equal(Buffer.from(await readFuseFile(fs, "/output/b")).toString(), "keep");
    await absent(fs, "/output/c");
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["a", "b"]);
    console.log(JSON.stringify({ missingMethod, linkCalls, fixtureSha256: digest(bytes), ...result }));
  }
});

test("H03 malicious hardlink target and destination vectors preserve outside VFS sentinels", async () => {
  for (const pivot of [false, true]) {
    const fs = await fixture();
    if (pivot) await symlinkFusePath(fs, "/outside", "/output/pivot");
    const bytes = archive(member({ name: "a", data: payload }), hardlink(pivot ? "pivot/evil" : "evil", pivot ? "a" : "../outside/sentinel"));
    const result = await tar(fs, ["-xf", "-", "-C", "/output"], { stdin: source(bytes) }, { limits });
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, pivot ? /symlink ancestor/ : /unsafe parent component/);
    assert.equal(Buffer.from(await readFuseFile(fs, "/outside/sentinel")).toString(), "must remain unchanged");
    assert.equal((await statFusePath(fs, "/outside/sentinel")).nlink, 1n);
    assert.deepEqual((await readFuseDirectory(fs, "/outside")).map(entry => new TextDecoder().decode(entry.name)), ["sentinel"]);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/output/a")), payload);
    assert.equal((await statFusePath(fs, "/output/a")).nlink, 1n);
    await absent(fs, "/output/evil");
    await absent(fs, "/outside/evil");
    if (pivot) assert.equal(await readlinkFusePath(fs, "/output/pivot"), "/outside");
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)).sort(), pivot ? ["a", "pivot"] : ["a"]);
    console.log(JSON.stringify({ pivot, fixtureSha256: digest(bytes), ...result }));
  }
});
