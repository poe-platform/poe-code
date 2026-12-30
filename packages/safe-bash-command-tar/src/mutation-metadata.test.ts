import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { createTarCommand } from "./index.js";
import { headerBytes } from "./format.js";

async function run(fs: FuseFileSystem, args: string[]) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createTarCommand({ limits: { chunkSize: 4096 } }).execute({
    command: "tar", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

test("tar one-file update avoids metadata IO for unrelated members", async () => {
  const original = Buffer.concat([
    ...Array.from({ length: 130 }, (_, index) => headerBytes({ name: `f${index}`, type: "0", linkname: "", size: 0, mode: 0o644, uid: 0, gid: 0, mtimeNs: 100000000000n })),
    Buffer.alloc(1024),
  ]);
  const results = [];
  for (const mode of ["r", "u"]) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/archive.tar", original);
    await writeFuseFile(fs, "/f0", Uint8Array.of(42));
    await setattrFusePath(fs, "/f0", { mtimeNs: 200_000_000_000n });
    const counts = { createAnonymous: 0, getattr: 0, read: 0, write: 0 };
    const view = new Proxy(fs, { get(target, key) {
      const value: unknown = Reflect.get(target, key);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        if (Object.hasOwn(counts, key)) counts[key as keyof typeof counts]++;
        return Reflect.apply(value, target, args);
      };
    } });
    const result = await run(view, [`-${mode}f`, "/archive.tar", "f0"]);
    assert.equal(result.exitCode, 0, result.stderr);
    const bytes = await readFuseFile(fs, "/archive.tar");
    assert.ok(original.subarray(0, -1024).equals(bytes.subarray(0, original.length - 1024)));
    results.push({ counts, bytes });
  }
  assert.deepEqual(results[1]!.bytes, results[0]!.bytes);
  for (const key of ["createAnonymous", "getattr", "read", "write"] as const) {
    // Preparing sources before copying can split the output buffer twice more.
    assert.ok(results[1]!.counts[key] <= results[0]!.counts[key] + (key === "write" ? 2 : 0), `${key}: update ${results[1]!.counts[key]}, append ${results[0]!.counts[key]}`);
  }
});

for (const seconds of [100, 200, 300, 301]) test(`tar update compares ${seconds} against the newest duplicate timestamp`, async () => {
  const fs = createMemoryFuseFileSystem();
  const original = Buffer.concat([
    ...[100, 300, 200].map(mtime => headerBytes({ name: "file", type: "0", linkname: "", size: 0, mode: 0o644, uid: 0, gid: 0, mtimeNs: BigInt(mtime) * 1_000_000_000n })),
    Buffer.alloc(1024),
  ]);
  await writeFuseFile(fs, "/archive.tar", original);
  await writeFuseFile(fs, "/file", Uint8Array.of(42));
  await setattrFusePath(fs, "/file", { mtimeNs: BigInt(seconds) * 1_000_000_000n });
  const result = await run(fs, ["-uf", "/archive.tar", "file"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await run(fs, ["-tf", "/archive.tar"])).stdout, "file\n".repeat(seconds > 300 ? 4 : 3));
  if (seconds <= 300) assert.ok(original.equals(await readFuseFile(fs, "/archive.tar")));
});

test("tar update creates a missing archive from recursively selected sources", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/files");
  await writeFuseFile(fs, "/files/keep", Uint8Array.of(42));
  await writeFuseFile(fs, "/files/skip", Uint8Array.of(43));
  const result = await run(fs, ["-uf", "/archive.tar", "--exclude=skip", "files"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await run(fs, ["-tf", "/archive.tar"])).stdout, "files/\nfiles/keep\n");
});

for (const format of ["gnu", "pax"]) for (const nanos of [100_400_000_000n, 100_500_000_000n, 100_600_000_000n]) {
  test(`tar ${format} update preserves timestamp precision for ${nanos}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", Uint8Array.of(42));
    await setattrFusePath(fs, "/file", { mtimeNs: 100_500_000_000n });
    assert.equal((await run(fs, ["-cf", "/archive.tar", `--format=${format}`, "file"])).exitCode, 0);
    const original = await readFuseFile(fs, "/archive.tar");
    await setattrFusePath(fs, "/file", { mtimeNs: nanos });
    const result = await run(fs, ["-uf", "/archive.tar", `--format=${format}`, "file"]);
    assert.equal(result.exitCode, 0, result.stderr);
    const newer = format === "pax" && nanos > 100_500_000_000n;
    assert.equal((await run(fs, ["-tf", "/archive.tar"])).stdout, "file\n".repeat(newer ? 2 : 1));
    if (!newer) assert.deepEqual(await readFuseFile(fs, "/archive.tar"), original);
  });
}

test("tar recursive update indexes transformed selected names", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/files");
  for (const name of ["keep", "skip"]) {
    await writeFuseFile(fs, `/files/${name}`, Uint8Array.of(42));
    await setattrFusePath(fs, `/files/${name}`, { mtimeNs: 100_000_000_000n });
  }
  await setattrFusePath(fs, "/files", { mtimeNs: 100_000_000_000n });
  const args = ["/archive.tar", "--transform=s/files/stored/", "--exclude=skip", "files"];
  assert.equal((await run(fs, ["-cf", ...args])).exitCode, 0);
  const original = await readFuseFile(fs, "/archive.tar");
  assert.equal((await run(fs, ["-uf", ...args])).exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/archive.tar"), original);
  await setattrFusePath(fs, "/files/keep", { mtimeNs: 200_000_000_000n });
  const result = await run(fs, ["-uf", ...args]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await run(fs, ["-tf", "/archive.tar"])).stdout, "stored/\nstored/keep\nstored/keep\n");
});

for (const mode of ["r", "u"] as const) test(`tar ${mode} stages global metadata and streams directory entries`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/files");
  await writeFuseFile(fs, "/initial", Uint8Array.of(1));
  assert.equal((await run(fs, ["-cf", "/archive.tar", "initial"])).exitCode, 0);
  for (let index = 129; index >= 0; index--) await writeFuseFile(fs, `/files/${String(index).padStart(3, "0")}`, Uint8Array.of(index));
  let spills = 0;
  const view = new Proxy(fs, { get(target, key) {
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<FuseFileSystem["createAnonymous"]>>) => {
      spills++;
      return fs.createAnonymous!(...args);
    };
    const value: unknown = Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const result = await run(view, [`-${mode}f`, "/archive.tar", "--sort=name", "files"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(spills > 0, "metadata must use owned scratch storage");
  const list = await run(fs, ["-tf", "/archive.tar"]);
  assert.equal(list.stdout, "initial\nfiles/\n" + Array.from({ length: 130 }, (_, index) => `files/${String(index).padStart(3, "0")}\n`).join(""));
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["archive.tar", "files", "initial"]);
});


test("tar update consults backed archive times and leaves unchanged archives untouched", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/files");
  for (let index = 0; index < 130; index++) {
    const path = `/files/${String(index).padStart(3, "0")}`;
    await writeFuseFile(fs, path, Uint8Array.of(index));
    await setattrFusePath(fs, path, { atimeNs: 1_000_000_000n, mtimeNs: 1_000_000_000n });
  }
  assert.equal((await run(fs, ["-cf", "/archive.tar", "--sort=name", "files"])).exitCode, 0);
  const before = await readFuseFile(fs, "/archive.tar");
  assert.equal((await run(fs, ["-uf", "/archive.tar", "files"])).exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/archive.tar"), before);
  await writeFuseFile(fs, "/files/129", Uint8Array.of(255));
  await setattrFusePath(fs, "/files/129", { atimeNs: 2_000_000_000n, mtimeNs: 2_000_000_000n });
  const update = await run(fs, ["-uf", "/archive.tar", "files"]);
  assert.equal(update.exitCode, 0, update.stderr);
  const list = await run(fs, ["-tf", "/archive.tar"]);
  assert.equal(list.stdout.split("\n").filter(name => name === "files/129").length, 2);
  assert.equal(list.stdout.split("\n").filter(name => name === "files/000").length, 1);
});

test("tar append excludes only its owned staging while traversing the archive parent", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/original", Uint8Array.of(1));
  await mkdirFusePath(fs, "/.tar-mutation-user");
  await writeFuseFile(fs, "/.tar-mutation-user/keep", Uint8Array.of(2));
  await mkdirFusePath(fs, "/.zip-metadata-user");
  await writeFuseFile(fs, "/.zip-metadata-user/keep", Uint8Array.of(3));
  assert.equal((await run(fs, ["-cf", "/archive.tar", "original"])).exitCode, 0);
  const appended = await run(fs, ["-rf", "/archive.tar", "."]);
  assert.equal(appended.exitCode, 0, appended.stderr);
  const list = await run(fs, ["-tf", "/archive.tar"]);
  assert.ok(list.stdout.includes("./.tar-mutation-user/keep\n"));
  assert.ok(list.stdout.includes("./.zip-metadata-user/keep\n"));
  assert.equal(list.stdout.split("\n").length, 8);
});

test("tar append preserves hardlinks and duplicate-path rebinding after metadata spills", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/initial", Uint8Array.of(1));
  assert.equal((await run(fs, ["-cf", "/archive.tar", "initial"])).exitCode, 0);
  await mkdirFusePath(fs, "/files");
  for (let index = 0; index < 130; index++) await writeFuseFile(fs, `/files/${String(index).padStart(3, "0")}`, Uint8Array.of(index));
  await linkFusePath(fs, "/files/000", "/alias");
  const appended = await run(fs, ["-rf", "/archive.tar", "--sort=name", "--atime-preserve", "files", "files/000", "alias"]);
  assert.equal(appended.exitCode, 0, appended.stderr);
  await mkdirFusePath(fs, "/out");
  const extracted = await run(fs, ["-xf", "/archive.tar", "-C", "/out"]);
  assert.equal(extracted.exitCode, 0, extracted.stderr);
  assert.equal((await statFusePath(fs, "/out/files/000")).ino, (await statFusePath(fs, "/out/alias")).ino);
  assert.deepEqual(await readFuseFile(fs, "/out/alias"), Uint8Array.of(0));
});
