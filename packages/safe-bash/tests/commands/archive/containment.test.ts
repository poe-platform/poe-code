import { rmdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { mkdirFusePath, writeFuseFile, symlinkFusePath, statFusePath, setattrFusePath, renameFusePath, readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { archive, direct, fixture, member, wrapped } from "./helpers.js";

test("tar refuses a parent symlink swap after native lookup", async () => {
  const { fs, shell } = await fixture();
  await mkdirFusePath(fs, "/out/sub");
  await mkdirFusePath(fs, "/private");
  await writeFuseFile(fs, "/work/archive", archive(member("sub/file", Buffer.from("payload"))));
  let swapped = false;
  const raced = wrapped(fs, {
    async lookup(parent, name, options) {
      const entry = await fs.lookup(parent, name, options);
      if (new TextDecoder().decode(name) === "sub" && !swapped) {
        swapped = true;
        await rmdirFusePath(fs, "/out/sub");
        await symlinkFusePath(fs, "../private", "/out/sub");
      }
      return entry;
    },
  });
  const result = await direct(["-xf", "/work/archive", "-C", "/out"], raced);
  assert.equal(swapped, true, result.stderr);
  assert.notEqual(result.exitCode, 0);
  await assert.rejects(statFusePath(fs, "/private/file", { followFinal: false }), { code: "ENOENT" });
  await shell.dispose();
});

for (const [name, bytes, method] of [
  ["directory creation", archive(member("sub/dir", undefined, "5")), "mkdir"],
  ["symlink creation", archive(member("sub/link", undefined, "2", "file")), "publishSymlink"],
  ["hardlink destination", archive(member("file", Buffer.from("payload")), member("sub/link", undefined, "1", "file")), "link"],
  ["file replacement", archive(member("sub/file", Buffer.from("payload"))), "publish"],
  ["directory permissions", archive(member("sub/", undefined, "5")), "setattr"],
  ["file timestamps", archive(member("sub/file", Buffer.from("payload"))), "publish"],
] as const) {
  test(`tar retains containment during ${name}`, async () => {
    const { fs, shell } = await fixture();
    await mkdirFusePath(fs, "/out/sub");
    await mkdirFusePath(fs, "/private");
    await writeFuseFile(fs, "/private/sentinel", Buffer.from("unchanged"));
    await writeFuseFile(fs, "/private/file", Buffer.from("private target"));
    await setattrFusePath(fs, "/private/file", { mode: 0o400 });
    await setattrFusePath(fs, "/private/file", { atimeNs: BigInt(1_000) * 1000000n, mtimeNs: BigInt(2_000) * 1000000n });
    const privateStat = await statFusePath(fs, "/private/file");
    if (method === "publish") await writeFuseFile(fs, "/out/sub/file", Buffer.from("old"));
    await writeFuseFile(fs, "/work/archive", bytes);
    let swapped = false;
    const core = fs;
    const raced = wrapped(fs, { [method]: async (...args: unknown[]) => {
      const parent = args[method === "link" ? 1 : 0] as Parameters<NonNullable<typeof core.getpath>>[0];
      const path = new TextDecoder().decode((await core.getpath!(parent)).bytes());
      if ((path === "/out/sub" || path.startsWith("/out/sub/")) && !swapped) {
        swapped = true;
        await renameFusePath(fs, "/out/sub", "/parked");
        await symlinkFusePath(fs, "../private", "/out/sub");
      }
      return Reflect.apply(core[method]!, core, args);
    } });
    const result = await direct(["-xf", "/work/archive", "-C", "/out"], raced);
    assert.equal(swapped, true, result.stderr);
    assert.notEqual(result.exitCode, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/private")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["file", "sentinel"]);
    assert.equal(Buffer.from(await readFuseFile(fs, "/private/file")).toString(), "private target");
    const after = await statFusePath(fs, "/private/file");
    assert.equal(after.mode, privateStat.mode);
    assert.equal(after.mtimeNs, privateStat.mtimeNs);
    assert.equal(Buffer.from(await readFuseFile(fs, "/private/sentinel")).toString(), "unchanged");
    await shell.dispose();
  });
}

test("tar refuses backends without atomic containment but still supports listing and stdout extraction", async () => {
  const { fs, shell } = await fixture();
  await writeFuseFile(fs, "/work/archive", archive(member("file", Buffer.from("payload"))));
  const unsupported = wrapped(fs, { publish: undefined });
  const result = await direct(["-xf", "archive", "-C", "/out"], unsupported);
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /atomic file publication/u);
  assert.deepEqual(await readFuseDirectory(fs, "/out"), []);
  assert.equal((await direct(["-tf", "archive"], unsupported)).exitCode, 0);
  const output = await direct(["-xOf", "archive"], unsupported);
  assert.equal(output.exitCode, 0);
  assert.equal(output.stdout, "payload");
  await shell.dispose();
});

test("tar native publication retains containment without ordinary writes", async () => {
  const { fs, shell } = await fixture();
  await mkdirFusePath(fs, "/out/sub");
  await mkdirFusePath(fs, "/private");
  await writeFuseFile(fs, "/work/archive", archive(member("sub/file", Buffer.from("payload"))));
  let swapped = false;
  const raced = wrapped(fs, {
    write: undefined, append: undefined, create: undefined,
    async publish(...args) {
      swapped = true;
      await renameFusePath(fs, "/out/sub", "/parked");
      await symlinkFusePath(fs, "../private", "/out/sub");
      return fs.publish!(...args);
    },
  });
  const result = await direct(["-xf", "/work/archive", "-C", "/out"], raced);
  assert.equal(swapped, true, result.stderr);
  assert.notEqual(result.exitCode, 0);
  assert.deepEqual(await readFuseDirectory(fs, "/private"), []);
  await assert.rejects(statFusePath(fs, "/parked/file", { followFinal: false }), { code: "ENOENT" });
  assert.deepEqual(await readFuseDirectory(fs, "/parked"), []);
  await shell.dispose();
});
