import { mkdirFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, statFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createTarCommand, type ArchiveCommandsOptions } from "../../../../src/commands/archive/index.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { FsError, type ByteSource } from "../../../../src/contracts/index.js";

import { archive, extended, fileData, member, opaque, record } from "./fixtures.js";

async function filesystem(): Promise<FuseFileSystem> {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/output");
  await mkdirFusePath(fs, "/outside");
  await writeFuseFile(fs, "/outside/keep", Buffer.from("outside unchanged"));
  return fs;
}

async function execute(fs: FuseFileSystem, bytes: Uint8Array, gzip = false, options: ArchiveCommandsOptions = {}, extra: string[] = [], listing = false) {
  const input = gzip ? gzipSync(bytes) : Buffer.from(bytes);
  const stdin: ByteSource = { async *[Symbol.asyncIterator]() {
    for (let offset = 0; offset < input.length; offset += 17) yield input.subarray(offset, offset + 17);
  } };
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  let collected = 0;
  const sink = (chunks: Buffer[]) => ({ async write(chunk: Uint8Array) {
    collected += chunk.length;
    assert.ok(collected <= 65536, "independent output capture limit");
    chunks.push(Buffer.from(chunk));
  } });
  const result = await createTarCommand(options).execute({
    command: "tar", args: [`-${listing ? "t" : "x"}${gzip ? "z" : ""}f`, "-", ...(listing ? [] : ["-C", "/output"]), ...extra],
    fs: fs, cwd: "/", env: {}, signal: AbortSignal.timeout(4000), stdin, stdout: sink(stdout), stderr: sink(stderr),
  });
  return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
}

async function rejected(bytes: Uint8Array, options: ArchiveCommandsOptions = {}, extra: string[] = [], diagnostic = /PAX|checksum|truncated|limit|unsupported|parent|orphan|charset|UTF-8|nonzero/i): Promise<void> {
  for (const gzip of [false, true]) {
    const fs = await filesystem();
    await writeFuseFile(fs, "/output/keep", Buffer.from("destination unchanged"));
    const result = await execute(fs, bytes, gzip, options, extra);
    assert.notEqual(result.exitCode, 0, `negative control accepted (${gzip ? "gzip" : "plain"})`);
    assert.match(result.stderr, diagnostic);
    assert.equal(Buffer.from(await readFuseFile(fs, "/output/keep")).toString(), "destination unchanged");
    assert.equal(Buffer.from(await readFuseFile(fs, "/outside/keep")).toString(), "outside unchanged");
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => Buffer.from(entry.name).toString()), ["keep"]);
    assert.deepEqual((await readFuseDirectory(fs, "/outside")).map(entry => Buffer.from(entry.name).toString()), ["keep"]);
  }
}

test("I01 opaque optional bytes cannot change effective size, path, type or literal dot-underscore members", async () => {
  const metadata = Buffer.concat([
    record("SCHILY.xattr.user.blob", opaque), record("path", "renamed-雪"),
    record("LIBARCHIVE.xattr.user.note", "AP8="), record("size", String(fileData.length)),
    record("SCHILY.xattr.user.path", Buffer.from("../outside/keep\0")),
  ]);
  const bytes = archive(
    member("metadata", metadata, "x"), member("raw", fileData, "0", "", 1),
    member("._literal", Buffer.from("ordinary file, not AppleDouble metadata")),
    member("metadata", Buffer.concat([record("SCHILY.xattr.user.type", opaque), record("linkpath", "renamed-雪")]), "x"),
    member("symbol", Buffer.alloc(0), "2", "raw"), member("following", Buffer.from("end")),
  );
  for (const gzip of [false, true]) {
    const fs = await filesystem();
    const listed = await execute(fs, bytes, gzip, {}, [], true);
    assert.equal(listed.exitCode, 0, listed.stderr);
    assert.equal(listed.stdout.toString(), "renamed-雪\n._literal\nsymbol\nfollowing\n");
    const result = await execute(fs, bytes, gzip);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/output/renamed-雪")), fileData);
    assert.equal((await statFusePath(fs, "/output/renamed-雪")).size, BigInt(fileData.length));
    assert.equal((await statFusePath(fs, "/output/renamed-雪", {followFinal:false})).type, "file");
    assert.equal((await statFusePath(fs, "/output/symbol", {followFinal:false})).type, "symlink");
    assert.equal(await readlinkFusePath(fs, "/output/symbol"), "renamed-雪");
    assert.equal(Buffer.from(await readFuseFile(fs, "/output/._literal")).toString(), "ordinary file, not AppleDouble metadata");
    assert.equal(Buffer.from(await readFuseFile(fs, "/output/following")).toString(), "end");
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => Buffer.from(entry.name).toString()).sort(), ["._literal", "following", "renamed-雪", "symbol"]);
    assert.equal(Buffer.from(await readFuseFile(fs, "/outside/keep")).toString(), "outside unchanged");
  }
});

test("I02 malformed opaque-value framing and checksum mutations fail before publication", async () => {
  const valid = record("SCHILY.xattr.user.blob", opaque);
  const space = valid.indexOf(32);
  const mutants = [
    Buffer.concat([Buffer.from(String(valid.length - 1)), valid.subarray(space)]),
    Buffer.concat([Buffer.from(String(valid.length + 1)), valid.subarray(space)]),
    Buffer.concat([valid.subarray(0, -1), Buffer.from("!")]),
    Buffer.concat([Buffer.from("0"), valid.subarray(space)]),
    Buffer.concat([Buffer.from("9007199254740993"), valid.subarray(space)]),
    Buffer.concat([valid, Buffer.from("garbage")]),
    record(Buffer.from([255]), opaque), record("SCHILY.xattr.user.bad\0key", opaque),
  ];
  const missingEquals = Buffer.from(valid);
  missingEquals[missingEquals.indexOf(61)] = 58;
  mutants.push(missingEquals);
  const crossedDelimiter = record("SCHILY.xattr.user.blob", "opaque");
  crossedDelimiter[crossedDelimiter.indexOf(61)] = 58;
  mutants.push(Buffer.concat([crossedDelimiter, record("path", "keep")]));
  for (const mutant of mutants) await rejected(extended(mutant));
  const corrupt = extended(valid);
  corrupt[0] = corrupt[0]! ^ 1;
  await rejected(corrupt, {}, [], /checksum/i);
  await rejected(extended(valid).subarray(0, 512 + valid.length - 1));
  await rejected(extended(valid).subarray(0, 512 + valid.length + 1));
});

test("I03 essential layout and effective-path controls remain fail-closed beside ignored metadata", async () => {
  for (const key of ["GNU.sparse.map", "GNU.sparse.name", "GNU.sparse.major", "GNU.sparse.realsize", "SCHILY.realsize", "SCHILY.filetype", "SUN.holesdata"]) {
    for (const type of ["x", "g"]) {
      const bytes = archive(member("metadata", Buffer.concat([record("SCHILY.xattr.user.blob", opaque), record(key, "1")]), type), member("keep", fileData));
      await rejected(bytes, {}, [], /unsupported/i);
      await rejected(bytes, {}, ["--exclude=*"], /unsupported/i);
    }
  }
  for (const value of [Buffer.from("../outside/keep"), Buffer.from([255]), Buffer.from("safe\0unsafe")]) {
    await rejected(extended(Buffer.concat([record("SCHILY.xattr.user.blob", opaque), record("path", value)])), {}, ["--strip-components=1", "--exclude=*"]);
  }
  await rejected(extended(Buffer.concat([record("SCHILY.xattr.user.blob", opaque), record("hdrcharset", "BINARY")])));
  await rejected(extended(record("SCHILY.xattr.user.blob", opaque), member("keep", Buffer.alloc(0), "S")), {}, [], /unsupported/i);
});

test("I04 discarded values still consume PAX, member, archive and effective-size budgets", async () => {
  const metadata = record("SCHILY.xattr.user.blob", Buffer.concat([opaque, Buffer.alloc(257, 255)]));
  const bytes = extended(metadata);
  for (const gzip of [false, true]) {
    const fs = await filesystem();
    const result = await execute(fs, bytes, gzip, { limits: { maxPaxBytes: metadata.length, maxEntryBytes: fileData.length, maxMembers: 2 } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/output/keep")), fileData);
  }
  await rejected(bytes, { limits: { maxPaxBytes: metadata.length - 1 } }, ["--exclude=*"], /limit/i);
  await rejected(bytes, { limits: { maxMembers: 1 } }, ["--exclude=*"], /limit/i);
  await rejected(bytes, { limits: { maxArchiveBytes: 512 } }, [], /limit/i);
  await rejected(extended(Buffer.concat([metadata, record("size", "8")])), { limits: { maxEntryBytes: 7 } }, ["--exclude=*"], /limit/i);
  await rejected(archive(member("metadata", metadata, "x")), {}, [], /orphan/i);
});

test("I05 fixed local nanoseconds and global precedence have separate virtual and native profile assertions", { timeout: 60000 }, async () => {
  const fixed = (local: string) => archive(
    member("global", record("mtime", "1700123400"), "g"),
    member("local", Buffer.concat([record("SCHILY.xattr.user.note", opaque), record("mtime", local)]), "x"),
    member("first", fileData), member("following", Buffer.from("second")),
  );
  const fs = await filesystem();
  const virtual = await execute(fs, fixed("1700123401.125"));
  assert.equal(virtual.exitCode, 0, virtual.stderr);
  assert.equal((await statFusePath(fs, "/output/first")).mtimeNs, 1700123401125000000n);
  assert.equal((await statFusePath(fs, "/output/following")).mtimeNs, 1700123400000000000n);

});

test("I06 opaque PAX hardlinks share writes and unsupported publication never copies", async () => {
  const bytes = archive(member("a", fileData), member("metadata", Buffer.concat([record("SCHILY.xattr.user.blob", opaque), record("linkpath", "a")]), "x"), member("b", Buffer.alloc(0), "1", "wrong"), member("c", Buffer.alloc(0), "1", "b"));
  for (const gzip of [false, true]) {
    const fs = await filesystem();
    const result = await execute(fs, bytes, gzip);
    assert.equal(result.exitCode, 0, result.stderr);
    const original = await statFusePath(fs, "/output/a", {followFinal:false});
    assert.ok(original.identityDomain);
    assert.ok(typeof original.dev === "bigint" && original.dev >= 0n);
    assert.ok(typeof original.ino === "bigint" && original.ino >= 0n);
    await writeFuseFile(fs, "/output/b", Buffer.from("shared"));
    await writeFuseFile(fs, "/output/a", Buffer.from("-append"), {flag:'a'});
    for (const name of ["a", "b", "c"]) {
      const stat = await statFusePath(fs, `/output/${name}`, {followFinal:false});
      assert.equal(stat.type, "file");
      assert.equal(stat.identityDomain, original.identityDomain);
      assert.equal(stat.dev, original.dev);
      assert.equal(stat.ino, original.ino);
      assert.equal(stat.nlink, 3n);
      assert.equal(Buffer.from(await readFuseFile(fs, `/output/${name}`)).toString(), "shared-append");
    }
  }
  for (const missing of [false, true]) {
    const fs = await filesystem();
    await writeFuseFile(fs, "/output/b", Buffer.from("keep b"));
    let linkCalls = 0;
    const native = fs;
    if (missing) delete native.link;
    else native.link = async () => { linkCalls++; throw new FsError("ENOTSUP"); };
    const result = await execute(fs, bytes, missing);
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, missing ? /support.*hardlink/i : /ENOTSUP/);
    // An available native link can reject this storage domain only when called.
    assert.equal(linkCalls, missing ? 0 : 1);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/output/a")), fileData);
    assert.equal((await statFusePath(fs, "/output/a")).nlink, 1n);
    assert.equal(Buffer.from(await readFuseFile(fs, "/output/b")).toString(), "keep b");
    await assert.rejects(statFusePath(fs, "/output/c", {followFinal:false}), { code: "ENOENT" });
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => Buffer.from(entry.name).toString()).sort(), ["a", "b"]);
  }
});
