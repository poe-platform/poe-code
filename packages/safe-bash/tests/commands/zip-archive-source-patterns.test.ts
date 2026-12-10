import { mkdirFusePath, readFuseDirectory, readFuseFile, resolveFusePath, setattrFusePath, writeFuseFile, type FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { archiveBytes, execute, fixture, modified } from "./zip-standard-flags.helpers.js";

async function sources() {
  const fs = await fixture(await archiveBytes([
    { name: "folder/a.txt", body: Buffer.from("old") },
    { name: "folder/sub/b.txt", body: Buffer.from("old") },
    { name: "other.bin", body: Buffer.from("old") },
  ]));
  await mkdirFusePath(fs, "/work/folder/sub", { recursive: true });
  for (const path of ["folder/a.txt", "folder/sub/b.txt", "other.bin"]) {
    await writeFuseFile(fs, `/work/${path}`, Buffer.from("NEWER"));
    await setattrFusePath(fs, `/work/${path}`, { atimeNs: BigInt(modified.getTime() + 10000) * 1000000n, mtimeNs: BigInt(modified.getTime() + 10000) * 1000000n });
  }
  return fs;
}

for (const flags of [[], ["-MM"], ["-j"], ["-u"], ["-f"]]) {
  test(`zip archive-name wildcard fallback rereads sources ${flags}`, async () => {
    const fs = await sources();
    const result = await execute("zip", fs, ["-q", ...flags, "sample.zip", "folder/*.txt"]);
    assert.equal(result.exitCode, 0, result.stderr);
    for (const name of ["folder/a.txt", "folder/sub/b.txt"]) {
      assert.equal((await execute("unzip", fs, ["-p", "sample.zip", name])).stdout.toString(), "NEWER");
    }
    assert.equal((await execute("unzip", fs, ["-p", "sample.zip", "other.bin"])).stdout.toString(), "old");
    assert.equal((await execute("unzip", fs, ["-p", "sample.zip", "a.txt"])).exitCode, 11);
  });
}
for (const flags of [["-nw"], ["-ws"]]) {
  test(`zip archive-source patterns respect wildcard controls ${flags}`, async () => {
    const fs = await sources();
    const before = await readFuseFile(fs, "/work/sample.zip");
    const result = await execute("zip", fs, ["-q", ...flags, "sample.zip", "folder/*.txt"]);
    assert.equal(result.exitCode, flags[0] === "-nw" ? 12 : 0, result.stderr);
    if (flags[0] === "-nw") assert.deepEqual(await readFuseFile(fs, "/work/sample.zip"), before);
    else {
      assert.equal((await execute("unzip", fs, ["-p", "sample.zip", "folder/a.txt"])).stdout.toString(), "NEWER");
      assert.equal((await execute("unzip", fs, ["-p", "sample.zip", "folder/sub/b.txt"])).stdout.toString(), "old");
    }
  });
}

test("zip archive-source pattern filters avoid reading excluded sources", async t => {
  const fs = await sources();
  const excluded = await resolveFusePath(fs, "/work/folder/sub/b.txt");
  t.after(() => excluded.forget());
  const guarded = new Proxy(fs, { get(target, property) {
    const value = Reflect.get(target, property);
    if (property === "read") return async (...args: Parameters<FuseFileSystem["read"]>) => {
      assert.notEqual(args[0], excluded.ino, "excluded source payload was read");
      return target.read(...args);
    };
    return typeof value === "function" ? value.bind(target) : value;
  } });
  await assert.rejects(readFuseFile(guarded, "/work/folder/sub/b.txt"), /excluded source payload was read/);
  const result = await execute("zip", guarded, ["-q", "sample.zip", "*.txt", "-x", "*/sub/*"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await execute("unzip", fs, ["-p", "sample.zip", "folder/a.txt"])).stdout.toString(), "NEWER");
});

test("zip recursive archive-source fallback updates archived names without discovering new children", async () => {
  const fs = await fixture(await archiveBytes([
    { name: "folder/", body: Buffer.alloc(0) },
    { name: "folder/a", body: Buffer.from("old") },
  ]));
  await writeFuseFile(fs, "/work/folder/a", Buffer.from("NEWER"));
  await writeFuseFile(fs, "/work/folder/new", Buffer.from("new"));
  const result = await execute("zip", fs, ["-qrj", "sample.zip", "folder*"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const { readZipArchive } = await import("../../src/commands/archive/zip-format.js");
  const { settings } = await import("../../src/commands/archive/internal.js");
  const archive = await readZipArchive(await readFuseFile(fs, "/work/sample.zip"), settings({}), new AbortController().signal);
  assert.deepEqual(archive.entries.map(entry => entry.name), ["folder/", "folder/a"]);
  assert.equal((await execute("unzip", fs, ["-p", "sample.zip", "folder/a"])).stdout.toString(), "NEWER");
});

test("zip new archives do not expand quoted source wildcards", async () => {
  const fs = await sources();
  const result = await execute("zip", fs, ["-q", "new.zip", "folder/*.txt"]);
  assert.equal(result.exitCode, 12, result.stderr);
  assert.equal((await readFuseDirectory(fs, "/work")).some(entry => new TextDecoder().decode(entry.name) === "new.zip"), false);
});

test("zip existing literal wildcard filename takes precedence over archive pattern fallback", async () => {
  const fs = await sources();
  await writeFuseFile(fs, "/work/folder/*.txt", Buffer.from("literal"));
  const result = await execute("zip", fs, ["-q", "sample.zip", "folder/*.txt"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await execute("unzip", fs, ["-p", "sample.zip", "folder/a.txt"])).stdout.toString(), "old");
  assert.equal((await execute("unzip", fs, ["-p", "sample.zip", "folder/\\*.txt"])).stdout.toString(), "literal");
});

for (const operand of ["missing/*.txt", "missing/a.txt"]) {
  test(`zip junk-path archive fallback matches basename and rereads stored source ${operand}`, async () => {
    const fs = await fixture(await archiveBytes([{ name: "a.txt", body: Buffer.from("old") }]));
    await writeFuseFile(fs, "/work/a.txt", Buffer.from("updated"));
    const result = await execute("zip", fs, ["-qjMM", "sample.zip", operand]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal((await execute("unzip", fs, ["-p", "sample.zip", "a.txt"])).stdout.toString(), "updated");
  });
}

test("zip junk-path strict fallback rejects unmatched basename despite archived full path", async () => {
  const fs = await fixture(await archiveBytes([{ name: "missing/a.txt", body: Buffer.from("old") }]));
  const before = await readFuseFile(fs, "/work/sample.zip");
  const result = await execute("zip", fs, ["-qjMM", "sample.zip", "missing/a.txt"]);
  assert.equal(result.exitCode, 18, result.stderr);
  assert.deepEqual(await readFuseFile(fs, "/work/sample.zip"), before);
});
