import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import { MemoryFileSystem } from "../../safe-fs/src/fs/memory/index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const fixtures = readFileSync(new URL("./fixtures/fuse-retained.tsv", import.meta.url), "utf8").trimEnd().split("\n");
for (const [index, fixture] of fixtures.entries()) {
  test(`shared retained inode fixture ${index}`, async () => {
    const [initial, appended, replacement, retained, position] = fixture.split("\t") as [string, string, string, string, string];
    const storage = new MemoryFileSystem();
    await storage.writeFile("/file", encode(initial));
    const fs = storage.fuse!;
    try {
      const entry = await fs.lookup(fs.root, encode("file"));
      const fh = await fs.open(entry.ino, { access: "readwrite" });
      await storage.rename("/file", "/moved");
      await storage.unlink("/moved");
      await storage.writeFile("/file", encode(replacement));
      await fs.forget(entry.ino, 1);
      assert.deepEqual(await fs.append!(entry.ino, fh, encode(appended)), { count: encode(appended).length, position: BigInt(position) });
      assert.equal(new TextDecoder().decode(await fs.read(entry.ino, fh, 0n, 100)), retained);
      assert.equal(new TextDecoder().decode(await storage.readFile("/file")), replacement);
      await fs.release(entry.ino, fh);
      await assert.rejects(fs.getattr(entry.ino), { code: "EBADF" });
    } finally { await fs.destroy(); }
  });
}

for (const value of readFileSync(new URL("./fixtures/fuse-payload-sizes.txt", import.meta.url), "utf8").trim().split("\n")) {
  test(`shared retained payload size ${value}`, async () => {
    const size = Number(value), payload = new Uint8Array(size).fill(97);
    const storage = new MemoryFileSystem();
    await storage.writeFile("/file", new Uint8Array());
    const fs = storage.fuse!;
    try {
      const entry = await fs.lookup(fs.root, encode("file"));
      const fh = await fs.open(entry.ino, { access: "readwrite" });
      assert.deepEqual(await fs.append!(entry.ino, fh, payload), { count: size, position: BigInt(size) });
      assert.deepEqual(await fs.read(entry.ino, fh, 0n, size), payload);
      assert.deepEqual(await fs.append!(entry.ino, fh, encode("!")), { count: 1, position: BigInt(size + 1) });
      await fs.release(entry.ino, fh);
      await fs.forget(entry.ino, 1);
    } finally { await fs.destroy(); }
  });
}

test("lookup checks parent type before name", async () => {
  const storage = new MemoryFileSystem();
  await storage.writeFile("/file", encode("abc"));
  const fs = storage.fuse!;
  try {
    const entry = await fs.lookup(fs.root, encode("file"));
    await assert.rejects(fs.lookup(entry.ino, encode("..")), { code: "ENOTDIR" });
  } finally { await fs.destroy(); }
});

test("shared path resolution fixtures", async () => {
  const { resolveFusePath } = await import("../../safe-fs/src/fs/fuse-runtime.js");
  const storage = new MemoryFileSystem();
  await storage.mkdir("/dir/sub", { recursive: true });
  await storage.writeFile("/dir/file", encode("payload"));
  await storage.symlink("sub", "/dir/link");
  await storage.symlink("/dir/file", "/absolute");
  await storage.symlink("/file", "/dir/absolute");
  await storage.symlink("loop", "/loop");
  const fs = storage.fuse!;
  const directory = await fs.lookup(fs.root, encode("dir"));
  try {
    for (const fixture of readFileSync(new URL("./fixtures/fuse-paths.tsv", import.meta.url), "utf8").trim().split("\n")) {
      const [path, follow, rooted, expected] = fixture.split("\t") as [string, string, string, string];
      const options = { followFinal: follow !== "nofollow", ...(rooted === "1" ? { root: directory.ino } : {}) };
      if (!expected.startsWith("/")) {
        await assert.rejects(resolveFusePath(fs, path, options), { code: expected }, fixture);
      } else {
        const entry = await resolveFusePath(fs, path, options);
        assert.deepEqual(entry.canonicalPath.bytes(), encode(expected), fixture);
        await entry.forget();
        await entry.forget();
      }
    }
  } finally { await fs.destroy(); }
});

test("shared publication targets retain bindings without creating files", async () => {
  const { resolveFusePublicationTarget } = await import("../../safe-fs/src/fs/fuse-runtime.js");
  const storage = new MemoryFileSystem();
  await storage.mkdir("/dir", { recursive: true });
  await storage.writeFile("/dir/file", encode("original"));
  await storage.symlink("/dir/new", "/alias");
  await storage.symlink("/dir/file", "/absolute");
  const fs = storage.fuse!;
  try {
    for (const fixture of readFileSync(new URL("./fixtures/fuse-targets.tsv", import.meta.url), "utf8").trim().split("\n")) {
      const [path, follow, name, state] = fixture.split("\t") as [string, string, string, string];
      const options = { followFinal: follow !== "nofollow" };
      if (state === "error") {
        await assert.rejects(resolveFusePublicationTarget(fs, path, options), { code: name }, fixture);
      } else {
        const target = await resolveFusePublicationTarget(fs, path, options);
        assert.deepEqual(target.name, encode(name), fixture);
        assert.equal(target.entry !== undefined, state === "existing", fixture);
        await fs.getattr(target.parent);
        if (path === "/alias") assert.equal(target.ancestors.length, 2);
        await target.forget();
        await target.forget();
      }
    }
    await assert.rejects(storage.lstat("/dir/new"), { code: "ENOENT" });
    assert.deepEqual(await storage.readFile("/dir/file"), encode("original"));
  } finally { await fs.destroy(); }
});

test("path cancellation overrides failure but publication target preserves it", async () => {
  const { resolveFusePath, resolveFusePublicationTarget } = await import("../../safe-fs/src/fs/fuse-runtime.js");
  for (const targetMode of [false, true]) {
    const storage = new MemoryFileSystem();
    await storage.mkdir("/locked");
    await storage.chmod("/locked", 0o600);
    const raw = storage.fuse!, abort = new AbortController(), cancelled = new Error("cancelled");
    const fs = { ...raw, async lookup(...args: Parameters<typeof raw.lookup>) {
      try { return await raw.lookup(...args); }
      catch (error) { abort.abort(cancelled); throw error; }
    } };
    try {
      if (targetMode) await assert.rejects(resolveFusePublicationTarget(fs, "/locked/new", { signal: abort.signal }), { code: "EACCES" });
      else await assert.rejects(resolveFusePath(fs, "/locked/new", { signal: abort.signal }), error => error === cancelled);
    } finally { await raw.destroy(); }
  }
});

test("shared creation flags preserve payload and acquisition semantics", async () => {
  for (const fixture of readFileSync(new URL("./fixtures/fuse-create.tsv", import.meta.url), "utf8").trim().split("\n")) {
    const [state, flag, creation, content] = fixture.split("\t") as [string, "w" | "wx" | "a" | "ax", string, string];
    const storage = new MemoryFileSystem();
    if (state === "exists") await storage.writeFile("/file", encode("original"));
    const fs = storage.fuse!;
    try {
      if (creation === "EEXIST") await assert.rejects(fs.create!(fs.root, encode("file"), { flag, access: "readwrite" }), { code: "EEXIST" }, fixture);
      else {
        const result = await fs.create!(fs.root, encode("file"), { flag, access: "readwrite" });
        assert.equal(result.creation, creation, fixture);
        await fs.release(result.ino, result.fh);
        await fs.forget(result.ino, 1);
      }
      assert.deepEqual(await storage.readFile("/file"), encode(content === "empty" ? "" : "original"), fixture);
    } finally { await fs.destroy(); }
  }
});

test("guarded creation and removal receipts reject stale and foreign revisions", async () => {
  const storage = new MemoryFileSystem();
  await storage.writeFile("/file", encode("original"));
  await storage.link("/file", "/alias");
  const fs = storage.fuse!;
  try {
    const file = await fs.lookup(fs.root, encode("file"));
    const before = file.attr.revision!;
    const receipt = await fs.unlink!(fs.root, encode("file"), { expected: before, returnReceipt: true });
    assert.equal(receipt!.entry.nlink, 1n);
    assert.notEqual(receipt!.entry.revision, before);
    await assert.rejects(fs.unlink!(fs.root, encode("alias"), { expected: before }), { code: "EAGAIN" });
    await storage.writeFile("/alias", encode("changed"));
    await assert.rejects(fs.unlink!(fs.root, encode("alias"), { expected: receipt!.entry.revision! }), { code: "EAGAIN" });
    await assert.rejects(fs.create!(fs.root, encode("alias"), { flag: "w", expected: receipt!.entry.revision! }), { code: "EAGAIN" });
    await assert.rejects(fs.create!(fs.root, encode("alias"), { flag: "w", expected: null }), { code: "EEXIST" });
    assert.deepEqual(await storage.readFile("/alias"), encode("changed"));
  } finally { await fs.destroy(); }
});

test("shared rename fixtures preserve entry identity and type rules", async () => {
  for (const fixture of readFileSync(new URL("./fixtures/fuse-rename.tsv", import.meta.url), "utf8").trim().split("\n")) {
    const [name, parentName, newName, noReplace, expected] = fixture.split("\t") as [string, string, string, string, string];
    const storage = new MemoryFileSystem();
    await storage.mkdir("/dir/sub", { recursive: true });
    await storage.mkdir("/empty");
    await storage.writeFile("/file", encode("data"));
    await storage.symlink("file", "/link");
    const fs = storage.fuse!;
    try {
      const dir = await fs.lookup(fs.root, encode("dir")), sub = await fs.lookup(dir.ino, encode("sub"));
      const source = await fs.lookup(fs.root, encode(name));
      const parent = parentName === "root" ? fs.root : sub.ino;
      if (expected !== "ok") await assert.rejects(fs.rename!(fs.root, encode(name), parent, encode(newName), { noReplace: noReplace === "true" }), { code: expected }, fixture);
      else {
        await fs.rename!(fs.root, encode(name), parent, encode(newName), { noReplace: noReplace === "true" });
        assert.equal((await fs.lookup(parent, encode(newName))).ino, source.ino, fixture);
      }
    } finally { await fs.destroy(); }
  }
});

test("hardlinks share retained inodes and never resurrect unlinked entries", async () => {
  const storage = new MemoryFileSystem();
  await storage.writeFile("/file", encode("original"));
  const fs = storage.fuse!;
  try {
    const file = await fs.lookup(fs.root, encode("file"));
    const alias = await fs.link!(file.ino, fs.root, encode("alias"));
    assert.equal(alias.ino, file.ino);
    assert.equal(alias.attr.nlink, 2n);
    await fs.unlink!(fs.root, encode("file"));
    await fs.unlink!(fs.root, encode("alias"));
    await assert.rejects(fs.link!(file.ino, fs.root, encode("resurrect")), { code: "ENOENT" });
    await assert.rejects(storage.lstat("/resurrect"), { code: "ENOENT" });
    await fs.forget(file.ino, 2);
  } finally { await fs.destroy(); }
});
