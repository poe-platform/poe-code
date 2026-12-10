import { expect, onTestFinished, test } from "vitest";
import { Volume } from "memfs";
import { createMemfsFuseFileSystem } from "../src/memfs-fuse.js";
import { type FuseRevision, type FuseFileHandle, mkdirFusePath, readFuseFile, removeFusePath, resolveFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

const bytes = (value: string) => new TextEncoder().encode(value);
function fixture() {
  const volume = new Volume();
  const fs = createMemfsFuseFileSystem(volume);
  onTestFinished(() => fs.destroy());
  return { volume, fs };
}

test("shares Playwright storage in both directions without copying a filesystem", async () => {
  const { volume, fs } = fixture();
  volume.writeFileSync("/native", "provider");
  expect(await readFuseFile(fs, "/native")).toEqual(bytes("provider"));
  await mkdirFusePath(fs, "/artifacts", { mode: 0o700 });
  await writeFuseFile(fs, "/artifacts/trace", bytes("trace"));
  expect(volume.readFileSync("/artifacts/trace", "utf8")).toBe("trace");
  await removeFusePath(fs, "/artifacts", { recursive: true });
  expect(volume.existsSync("/artifacts")).toBe(false);
});

test("retains an unlinked file across memfs inode-number reuse and path replacement", async () => {
  const { volume, fs } = fixture();
  volume.writeFileSync("/old", "old");
  const before = volume.statSync("/old").ino;
  const held = await resolveFusePath(fs, "/old"), fh = await fs.open(held.ino);
  await held.forget();
  volume.unlinkSync("/old"); volume.writeFileSync("/old", "new");
  expect(volume.statSync("/old").ino).toBe(before);
  const replacement = await fs.lookup(fs.root, bytes("old"));
  expect(await fs.sameInode!(held.ino, replacement.ino)).toBe(false);
  expect(await fs.read(held.ino, fh, 0n, 3)).toEqual(bytes("old"));
  await fs.release(held.ino, fh); await fs.forget(replacement.ino, 1);
  await expect(fs.getattr(held.ino)).rejects.toMatchObject({ code: "EBADF" });
  expect(volume.readFileSync("/old", "utf8")).toBe("new");
});

test("retains renamed directory authority and never follows a replacement symlink", async () => {
  const { volume, fs } = fixture();
  volume.mkdirSync("/work"); volume.mkdirSync("/outside");
  const directory = await fs.lookup(fs.root, bytes("work"));
  volume.renameSync("/work", "/moved"); volume.symlinkSync("/outside", "/work");
  const child = await fs.create!(directory.ino, bytes("file"), { flag: "wx" });
  await fs.release(child.ino, child.fh); await fs.forget(child.ino, 1); await fs.forget(directory.ino, 1);
  expect(volume.existsSync("/moved/file")).toBe(true);
  expect(volume.existsSync("/outside/file")).toBe(false);
  const link = await fs.lookup(fs.root, bytes("work"));
  expect(link.attr.type).toBe("symlink");
  expect(await fs.readlink(link.ino)).toEqual(bytes("/outside"));
  await expect(fs.opendir(link.ino)).rejects.toMatchObject({ code: "ENOTDIR" });
  await fs.forget(link.ino, 1);
});

test("rejects invalid components and preserves long UTF-8 names accepted by memfs", async () => {
  const { volume, fs } = fixture();
  for (const name of [bytes(""), bytes("."), bytes(".."), bytes("a/b"), bytes("a\0b"), Uint8Array.of(255)]) {
    await expect(fs.lookup(fs.root, name)).rejects.toMatchObject({ code: "EINVAL" });
  }
  const name = "é".repeat(257);
  volume.writeFileSync(`/${name}`, "long");
  expect(await readFuseFile(fs, `/${name}`)).toEqual(bytes("long"));
});

test("directory pages are bounded, repeatable, rewindable and retain their directory", async () => {
  const { volume, fs } = fixture();
  volume.mkdirSync("/dir"); for (let index = 0; index < 50; index++) volume.writeFileSync(`/dir/${index}`, "");
  const entry = await fs.lookup(fs.root, bytes("dir")), dh = await fs.opendir(entry.ino);
  await fs.forget(entry.ino, 1); volume.renameSync("/dir", "/moved"); volume.mkdirSync("/dir");
  expect(await fs.readdir(entry.ino, dh, 0n, 0)).toEqual({ entries: [], eof: false });
  const first = await fs.readdir(entry.ino, dh, 0n, 7);
  expect(first.entries).toHaveLength(7);
  const next = await fs.readdir(entry.ino, dh, first.entries.at(-1)!.nextOffset, 7);
  expect(next.entries.map(item => new TextDecoder().decode(item.name))).toEqual(["7", "8", "9", "10", "11", "12", "13"]);
  expect(await fs.readdir(entry.ino, dh, 0n, 7)).toEqual(first);
  expect(await fs.readdir(entry.ino, dh, 50n, 7)).toEqual({ entries: [], eof: true });
  await fs.releasedir(entry.ino, dh);
});

test("does not advertise atomic operations and rejects requested guards before effects", async () => {
  const { volume, fs } = fixture();
  volume.writeFileSync("/file", "keep");
  expect(fs.publish).toBeUndefined();
  expect((await fs.getattr(fs.root)).atomicPublication).toBe(false);
  await expect(fs.unlink!(fs.root, bytes("file"), { entries: [{ parent: fs.root, name: bytes("file"), expected: null }] })).rejects.toMatchObject({ code: "ENOTSUP" });
  await expect(fs.create!(fs.root, bytes("file"), { flag: "w", ancestors: [{ parent: fs.root, name: bytes("file"), ino: fs.root }] })).rejects.toMatchObject({ code: "ENOTSUP" });
  expect(volume.readFileSync("/file", "utf8")).toBe("keep");
});

test("reset revokes old authority without redirecting it into the new volume", async () => {
  const { volume, fs } = fixture();
  volume.writeFileSync("/file", "old");
  const file = await fs.lookup(fs.root, bytes("file")), fh = await fs.open(file.ino);
  volume.reset(); volume.writeFileSync("/file", "new");
  await expect(fs.read(file.ino, fh, 0n, 3)).rejects.toMatchObject({ code: "EBADF" });
  await expect(fs.lookup(fs.root, bytes("file"))).rejects.toMatchObject({ code: "EBADF" });
  await fs.destroy();
  expect(volume.readFileSync("/file", "utf8")).toBe("new");
});

test("captures open permissions and rejects cancellation before mutation", async () => {
  const { volume, fs } = fixture();
  volume.writeFileSync("/file", "data");
  const file = await fs.lookup(fs.root, bytes("file")), fh = await fs.open(file.ino);
  volume.chmodSync("/file", 0);
  await expect(fs.open(file.ino)).rejects.toMatchObject({ code: "EACCES" });
  expect(await fs.read(file.ino, fh, 0n, 4)).toEqual(bytes("data"));
  const signal = AbortSignal.abort(new Error("stopped"));
  await expect(fs.unlink!(fs.root, bytes("file"), { signal })).rejects.toBe(signal.reason);
  expect(volume.existsSync("/file")).toBe(true);
  await fs.release(file.ino, fh); await fs.forget(file.ino, 1);
});

test("reentrant destruction closes admission and borrows rather than destroys memfs", async () => {
  const { volume, fs } = fixture();
  let destruction: Promise<void> | undefined, refused: Promise<unknown> | undefined;
  volume._core.root.changes.listen(() => {
    destruction = fs.destroy();
    refused = expect(fs.lookup(fs.root, bytes("file"))).rejects.toMatchObject({ code: "EBADF" });
  });
  await fs.create!(fs.root, bytes("file"), { flag: "wx" });
  await destruction; await refused;
  expect(volume.existsSync("/file")).toBe(true);
  expect(fs.destroy()).toBe(destruction);
});

for (const operation of ["open", "write"] as const) test(`refuses unsupported ${operation} ancestry before touching shared storage`, async () => {
  const { fs, volume } = fixture();
  volume.writeFileSync("/file", "original");
  const entry = await resolveFusePath(fs, "/file"), fh = await fs.open(entry.ino, { access: "readwrite" });
  const options = { ancestors: [{ parent: fs.root, name: bytes("file"), ino: entry.ino }] };
  try {
    await expect(operation === "open" ? fs.open(entry.ino, { access: "write", ...options })
      : fs.write!(entry.ino, fh, 0n, bytes("new"), options)).rejects.toMatchObject({ code: "ENOTSUP" });
    expect(volume.readFileSync("/file", "utf8")).toBe("original");
  } finally { await fs.release(entry.ino, fh); await entry.forget(); }
});


test("refuses exact revision guards on retained unlinked files without hiding bad handles or cancellation", async () => {
  const { volume, fs } = fixture();
  volume.writeFileSync("/file", "held");
  const file = await fs.lookup(fs.root, bytes("file")), fh = await fs.open(file.ino);
  volume.unlinkSync("/file");
  const expected = {} as FuseRevision;
  try {
    expect((await fs.getattr(file.ino, fh)).revision).toBeUndefined();
    await expect(fs.getattr(file.ino, fh, { expected })).rejects.toMatchObject({ code: "ENOTSUP" });
    await expect(fs.getattr(fs.root, undefined, { expected })).rejects.toMatchObject({ code: "ENOTSUP" });
    await expect(fs.getattr(file.ino, {} as FuseFileHandle, { expected })).rejects.toMatchObject({ code: "EBADF" });
    const signal = AbortSignal.abort(new Error("stopped"));
    await expect(fs.getattr(file.ino, fh, { expected, signal })).rejects.toBe(signal.reason);
    expect(await fs.read(file.ino, fh, 0n, 4)).toEqual(bytes("held"));
  } finally { await fs.release(file.ino, fh); await fs.forget(file.ino, 1); }
});
