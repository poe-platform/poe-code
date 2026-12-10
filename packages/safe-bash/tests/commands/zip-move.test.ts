import { linkFusePath, mkdirFusePath, readFuseFile, renameFusePath, setattrFusePath, statFusePath, symlinkFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { archiveBytes, execute, binary, compressed, modified } from "./zip-standard-flags.helpers.js";
import { createMemoryFuseFileSystem } from "../../../safe-fs/src/fs/memory/index.js";

import { toByteSource } from "../../src/contracts/index.js";

async function fixture(bytes?: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/folder", { recursive: true });
  await writeFuseFile(fs, "/work/binary", binary);
  await writeFuseFile(fs, "/work/folder/data", compressed);
  await writeFuseFile(fs, "/work/sample.zip", bytes ?? await archiveBytes());
  return fs;
}

for (const flag of ["-m", "--move"]) {
  test(`zip ${flag} deletes sources only after archive publication`, async () => {
    const fs = await fixture();
    const result = await execute("zip", fs, ["-q", flag, "out.zip", "binary"]);
    assert.equal(result.exitCode, 0, result.stderr);
    await assert.rejects(statFusePath(fs, "/work/binary", {followFinal:false}), { code: "ENOENT" });
    assert.deepEqual((await execute("unzip", fs, ["-p", "out.zip", "binary"])).stdout, Buffer.from([0,255,128,13,10,65]));
  });
}
for (const flags of ["-um", "-fm", "-FSm"]) {
  test(`zip unchanged ${flags} deletes archived selected source with native status`, async () => {
    const fs = await fixture(await archiveBytes([{ name: "binary", body: Buffer.from("old") }]));
    await writeFuseFile(fs, "/work/binary", Buffer.from("old"));
    await setattrFusePath(fs, "/work/binary", {atimeNs:BigInt(modified.getTime())*1000000n,mtimeNs:BigInt(modified.getTime())*1000000n});
    const before = await readFuseFile(fs, "/work/sample.zip");
    const result = await execute("zip", fs, ["-q", flags, "sample.zip", "binary"]);
    assert.equal(result.exitCode, flags === "-FSm" ? 0 : 12, result.stderr);
    await assert.rejects(statFusePath(fs, "/work/binary", {followFinal:false}), { code: "ENOENT" });
    assert.deepEqual(await readFuseFile(fs, "/work/sample.zip"), before);
  });
}
for (const links of [false,true]) {
  test(`zip move removes symlink pathname while preserving target (stored=${links})`, async () => {
    const fs = await fixture();
    await symlinkFusePath(fs, "binary", "/work/link");
    const result = await execute("zip", fs, [links ? "-qmy" : "-qm", "out.zip", "link"]);
    assert.equal(result.exitCode, 0, result.stderr);
    await assert.rejects(statFusePath(fs, "/work/link", {followFinal:false}), { code: "ENOENT" });
    assert.equal((await statFusePath(fs, "/work/binary", {followFinal:false})).type, "file");
  });
}
for (const omit of [false,true]) {
  test(`zip recursive move removes selected directories only (D=${omit})`, async () => {
    const fs = await fixture();
    const result = await execute("zip", fs, [omit ? "-qrmD" : "-qrm", "out.zip", "folder"]);
    assert.equal(result.exitCode, 0, result.stderr);
    await assert.rejects(statFusePath(fs, "/work/folder/data", {followFinal:false}), { code: "ENOENT" });
    if (omit) assert.equal((await statFusePath(fs, "/work/folder", {followFinal:false})).type, "directory");
    else await assert.rejects(statFusePath(fs, "/work/folder", {followFinal:false}), { code: "ENOENT" });
  });
}

test("zip move preserves excluded sources and nonempty selected directories", async () => {
  const fs = await fixture();
  await writeFuseFile(fs, "/work/folder/keep", Buffer.from("keep"));
  const result = await execute("zip", fs, ["-qrm", "out.zip", "folder", "-x", "*/keep"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await statFusePath(fs, "/work/folder", {followFinal:false})).type, "directory");
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/folder/keep")).toString(), "keep");
  await assert.rejects(statFusePath(fs, "/work/folder/data", {followFinal:false}), { code: "ENOENT" });
});

test("zip move does not delete sources when integrity rejects retained payload", async () => {
  const fs = await fixture(await archiveBytes([{ name: "bad", body: Buffer.from("bad") }], entries => { entries[0]!.crc32 = 1; }));
  const result = await execute("zip", fs, ["-qmT", "sample.zip", "binary"]);
  assert.equal(result.exitCode, 8, result.stderr);
  assert.equal((await statFusePath(fs, "/work/binary", {followFinal:false})).type, "file");
});

test("zip move does not delete sources when publication fails", async () => {
  const fs = await fixture();
  const rejected = new Proxy(fs, { get(target, property) {
    if (property === "publish") return async () => { throw Error("publication rejected"); };
    const value = Reflect.get(target, property);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const result = await execute("zip", rejected, ["-qm", "out.zip", "binary"]);
  assert.equal(result.exitCode, 2, result.stderr);
  assert.equal((await statFusePath(fs, "/work/binary", {followFinal:false})).type, "file");
});

test("zip move refuses replacement source after publication", async () => {
  const fs = await fixture();
  const replaced = new Proxy(fs, { get(target, property) {
    const value = Reflect.get(target, property);
    if (property === "publish") return async (...args: Parameters<NonNullable<FuseFileSystem["publish"]>>) => {
      const result = await value.apply(target,args);
      await renameFusePath(fs, "/work/binary", "/work/original");
      await writeFuseFile(fs, "/work/binary", Buffer.from("replacement"));
      return result;
    };
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const result = await execute("zip", replaced, ["-m", "out.zip", "binary"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout.toString(), /error deleting binary/);
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/binary")).toString(), "replacement");
});

test("zip stdout move requires successful stream completion", async () => {
  const fs = await fixture();
  const result = await execute("zip", fs, ["-qm", "-", "binary"]);
  assert.equal(result.exitCode, 0, result.stderr);
  await assert.rejects(statFusePath(fs, "/work/binary", {followFinal:false}), { code: "ENOENT" });
  await writeFuseFile(fs, "/work/input", Buffer.from("a"));
  const failed = await execute("zip", fs, ["-qm", "-", "input"], {}, { stdout: { async write() { throw Error("output failed"); } } });
  assert.equal(failed.exitCode, 2);
  assert.equal((await statFusePath(fs, "/work/input", {followFinal:false})).type, "file");
  const stdin = await execute("zip", fs, ["-qm", "out.zip", "-"], {}, { stdin: toByteSource("stdin") });
  assert.equal(stdin.exitCode, 0, stdin.stderr);
});

test("zip move archives and removes multiple hardlinks without adopting unrelated mutations", async () => {
  const fs = await fixture();
  await linkFusePath(fs, "/work/binary", "/work/alias");
  const result = await execute("zip", fs, ["-qm", "out.zip", "binary", "alias"]);
  assert.equal(result.exitCode, 0, result.stderr);
  for (const name of ["binary", "alias"]) {
    await assert.rejects(statFusePath(fs, `/work/${name}`, {followFinal:false}), { code: "ENOENT" });
    assert.deepEqual((await execute("unzip", fs, ["-p", "out.zip", name])).stdout, binary);
  }
});

test("zip move refuses unsupported removal capability before publication", async () => {
  const fs = await fixture();
  const unsupported = new Proxy(fs, { get(target, property) {
    if (property === "unlink") return undefined;
    const value = Reflect.get(target, property);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const result = await execute("zip", unsupported, ["-qm", "out.zip", "binary"]);
  assert.equal(result.exitCode, 2, result.stderr);
  assert.match(result.stderr, /conditional source removal/);
  assert.equal((await statFusePath(fs, "/work/binary", {followFinal:false})).type, "file");
  await assert.rejects(statFusePath(fs, "/work/out.zip", {followFinal:false}), { code: "ENOENT" });
});

for (const quiet of [false, true]) {
  test(`zip move permission refusal retains success status and respects quiet (${quiet})`, async () => {
    const fs = await fixture();
    await setattrFusePath(fs, "/work/folder", {mode:0o555});
    const result = await execute("zip", fs, [quiet ? "-qm" : "-m", "out.zip", "folder/data"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal((await statFusePath(fs, "/work/folder/data", {followFinal:false})).type, "file");
    assert.equal(result.stdout.toString().includes("error deleting folder/data"), !quiet);
    assert.deepEqual((await execute("unzip", fs, ["-p", "out.zip", "folder/data"])).stdout, compressed);
  });
}

test("zip move never adopts foreign hardlink mutation during snapshot refresh", async () => {
  const fs = await fixture();
  await linkFusePath(fs, "/work/binary", "/work/alias");
  const mutated = new Proxy(fs, { get(target, property) {
    const value = Reflect.get(target, property);
    if (property === "unlink") return async (...args: Parameters<NonNullable<FuseFileSystem["unlink"]>>) => {
      const result = await value.apply(target,args);
      if (new TextDecoder().decode(args[1]) === "binary") await writeFuseFile(fs, "/work/alias", Buffer.from("changed"));
      return result;
    };
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const result = await execute("zip", mutated, ["-m", "out.zip", "binary", "alias"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout.toString(), /error deleting alias/);
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/alias")).toString(), "changed");
});

test("zip move cancellation after publication preserves source pathname", async () => {
  const fs = await fixture();
  const controller = new AbortController();
  const cancelled = new Proxy(fs, { get(target, property) {
    const value = Reflect.get(target, property);
    if (property === "publish") return async (...args: Parameters<NonNullable<FuseFileSystem["publish"]>>) => {
      const result = await value.apply(target,args);
      controller.abort(false);
      return result;
    };
    return typeof value === "function" ? value.bind(target) : value;
  } });
  await assert.rejects(execute("zip", cancelled, ["-qm", "out.zip", "binary"], {}, { signal: controller.signal }), error => error === false);
  assert.equal((await statFusePath(fs, "/work/binary", {followFinal:false})).type, "file");
  assert.equal((await statFusePath(fs, "/work/out.zip", {followFinal:false})).type, "file");
});
