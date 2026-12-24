import { createMemoryFuseFileSystem as createPublicFileSystem, readFuseFile as readPublicFile, writeFuseFile as writePublicFile } from "@poe-platform/safe-fs/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import {
  mkdirFusePath,
  linkFusePath,
  readFuseDirectory,
  readFuseFile,
  readlinkFusePath,
  renameFusePath,
  removeFusePath,
  setattrFusePath,
  statFusePath,
  symlinkFusePath,
  writeFuseFile
} from "@poe-platform/safe-fs/runtime-core";
import { createConfigTransaction } from "./transaction.js";

const bytes = (value: string) => new TextEncoder().encode(value);

it.each(["write", "metadata", "rename"])("refuses %s of a hardlinked base file without splitting its aliases", async operation => {
  const { base, transaction, fs } = await fixture();
  await linkFusePath(base, "/config/first", "/alias");
  const change = operation === "write" ? writeFuseFile(fs, "/config/first", bytes("changed"))
    : operation === "metadata" ? setattrFusePath(fs, "/config/first", { mode: 0o600 })
    : renameFusePath(fs, "/config/first", "/config/moved");
  await expect(change).rejects.toMatchObject({ code: "ENOTSUP", message: expect.stringContaining("hardlinks") });
  await transaction.commit();
  expect(await readFuseFile(base, "/config/first")).toEqual(bytes("original"));
  expect(await readFuseFile(base, "/alias")).toEqual(bytes("original"));
  expect((await statFusePath(base, "/config/first")).nlink).toBe(2n);
  await expect(statFusePath(base, "/config/moved")).rejects.toMatchObject({ code: "ENOENT" });
});

it.each(["rmdir", "mkdir", "create", "symlink"] as const)(
  "does not commit a refused %s mutation",
  async (method) => {
    const { base, transaction, fs } = await fixture();
    const name = bytes("config");
    const operation = method === "rmdir" ? fs.rmdir!(fs.root, name)
      : method === "mkdir" ? fs.mkdir!(fs.root, name, 0o700)
      : method === "create" ? fs.create!(fs.root, name, { access: "write", flag: "wx" })
      : fs.symlink!(fs.root, name, bytes("other"));
    await expect(operation).rejects.toHaveProperty("code");
    await transaction.commit();
    expect(await readFuseFile(base, "/config/first")).toEqual(bytes("original"));
  }
);

it.each(["directory-directory", "directory-file", "file-directory"])(
  "commits replacement of %s",
  async (replacement) => {
    const { base, transaction, fs } = await fixture();
    const target = replacement.startsWith("directory") ? "/config" : "/config/first";
    await removeFusePath(fs, target, { recursive: true });
    if (replacement.endsWith("directory")) {
      await mkdirFusePath(fs, target);
      await writeFuseFile(fs, `${target}/new`, bytes("replacement"));
    } else await writeFuseFile(fs, target, bytes("replacement"));
    await transaction.commit();
    expect(await readFuseFile(base, replacement.endsWith("directory") ? `${target}/new` : target))
      .toEqual(bytes("replacement"));
    if (replacement === "directory-directory")
      await expect(statFusePath(base, "/config/first")).rejects.toMatchObject({ code: "ENOENT" });
  }
);

it.each(["directory-directory", "directory-file", "file-directory"])(
  "restores replacement of %s after a later commit failure",
  async (replacement) => {
    const { base, transaction, fs } = await fixture();
    const target = replacement.startsWith("directory") ? "/config" : "/config/first";
    await removeFusePath(fs, target, { recursive: true });
    if (replacement.endsWith("directory")) {
      await mkdirFusePath(fs, target);
      await writeFuseFile(fs, `${target}/new`, bytes("replacement"));
    } else await writeFuseFile(fs, target, bytes("replacement"));
    await writeFuseFile(fs, "/later", bytes("later"));
    const rename = base.rename!.bind(base);
    vi.spyOn(base, "rename").mockImplementation(async (parent, name, destination, target, options) => {
      if (new TextDecoder().decode(target) === "later") throw new Error("later failure");
      return rename(parent, name, destination, target, options);
    });
    await expect(transaction.commit()).rejects.toThrow("later failure");
    expect(await readFuseFile(base, "/config/first")).toEqual(bytes("original"));
    expect((await readFuseDirectory(base, "/")).map(entry => new TextDecoder().decode(entry.name)))
      .toEqual(["config"]);
    expect((await readFuseDirectory(base, "/config")).map(entry => new TextDecoder().decode(entry.name)))
      .toEqual(["first"]);
  }
);

it("reports post-commit garbage cleanup failure only from destroy", async () => {
  const base = createMemoryFuseFileSystem();
  onTestFinished(() => base.destroy());
  await writeFuseFile(base, "/file", bytes("original"));
  const transaction = createConfigTransaction(base);
  await writeFuseFile(transaction.fs, "/file", bytes("updated"));
  const failure = new Error("garbage cleanup failed");
  vi.spyOn(base, "unlink").mockRejectedValue(failure);
  await expect(transaction.commit()).resolves.toBeUndefined();
  expect(await readFuseFile(base, "/file")).toEqual(bytes("updated"));
  await expect(transaction.destroy()).rejects.toBe(failure);
});
async function fixture() {
  const base = createMemoryFuseFileSystem();
  onTestFinished(() => base.destroy());
  await mkdirFusePath(base, "/config");
  await writeFuseFile(base, "/config/first", bytes("original"));
  const transaction = createConfigTransaction(base);
  onTestFinished(() => transaction.destroy());
  return { base, transaction, fs: transaction.fs };
}

it("stages native writes, nested directories and symlinks until commit", async () => {
  const { base, transaction, fs } = await fixture();
  await writeFuseFile(fs, "/config/first", bytes("changed"));
  await mkdirFusePath(fs, "/config/new/nested", { recursive: true });
  await writeFuseFile(fs, "/config/new/nested/file", bytes("new"));
  await symlinkFusePath(fs, "first", "/config/current");
  expect(await readFuseFile(base, "/config/first")).toEqual(bytes("original"));
  await expect(statFusePath(base, "/config/new")).rejects.toMatchObject({ code: "ENOENT" });
  await transaction.commit();
  expect(await readFuseFile(base, "/config/first")).toEqual(bytes("changed"));
  expect(await readFuseFile(base, "/config/new/nested/file")).toEqual(bytes("new"));
  expect(await readlinkFusePath(base, "/config/current")).toBe("first");
});

it("discards staged writes and leaves the borrowed filesystem usable", async () => {
  const { base, transaction, fs } = await fixture();
  await writeFuseFile(fs, "/config/first", bytes("changed"));
  await transaction.destroy();
  await transaction.destroy();
  expect(await readFuseFile(base, "/config/first")).toEqual(bytes("original"));
  await expect(statFusePath(fs, "/config")).rejects.toMatchObject({ code: "EBADF" });
});

it("commits native publication over an existing destination and later metadata changes", async () => {
  const { base, transaction, fs } = await fixture();
  const parent = await fs.lookup(fs.root, bytes("config"));
  const previous = await fs.lookup(parent.ino, bytes("first"));
  const published = await fs.publish!(parent.ino, bytes("first"), (async function* () {
    yield bytes("published");
  })(), { expected: previous.attr.revision!, maxBytes: 100 });
  await fs.setattr!(published.ino, { mode: 0o640 });
  await fs.forget(published.ino, 1);
  await fs.forget(previous.ino, 1);
  await fs.forget(parent.ino, 1);
  await transaction.commit();
  expect(await readFuseFile(base, "/config/first")).toEqual(bytes("published"));
  expect((await statFusePath(base, "/config/first")).mode! & 0o7777).toBe(0o640);
});

it("commits through the retained parent after its pathname is replaced", async () => {
  const { base, transaction, fs } = await fixture();
  await mkdirFusePath(base, "/outside");
  await writeFuseFile(base, "/outside/first", bytes("outside"));
  await writeFuseFile(fs, "/config/first", bytes("changed"));
  await renameFusePath(base, "/config", "/saved");
  await symlinkFusePath(base, "/outside", "/config");
  await transaction.commit();
  expect(await readFuseFile(base, "/saved/first")).toEqual(bytes("changed"));
  expect(await readFuseFile(base, "/outside/first")).toEqual(bytes("outside"));
});

it("replaces a final symlink without following its target", async () => {
  const { base, transaction, fs } = await fixture();
  await symlinkFusePath(base, "first", "/config/link");
  await writeFuseFile(fs, "/config/temporary", bytes("replacement"));
  await renameFusePath(fs, "/config/temporary", "/config/link");
  await transaction.commit();
  expect(await readFuseFile(base, "/config/first")).toEqual(bytes("original"));
  expect(await readFuseFile(base, "/config/link")).toEqual(bytes("replacement"));
  expect((await statFusePath(base, "/config/link", { followFinal: false })).type).toBe("file");
});

it("restores earlier files and symlinks when a later commit fails", async () => {
  const { base, transaction, fs } = await fixture();
  await symlinkFusePath(base, "first", "/config/link");
  await writeFuseFile(fs, "/config/temp", bytes("replacement"));
  await renameFusePath(fs, "/config/temp", "/config/link");
  await writeFuseFile(fs, "/config/first", bytes("changed"));
  await writeFuseFile(fs, "/config/later", bytes("later"));
  const rename = base.rename!.bind(base);
  vi.spyOn(base, "rename").mockImplementation(
    async (parent, name, destination, target, options) => {
      if (new TextDecoder().decode(target) === "later") throw new Error("commit failed");
      return rename(parent, name, destination, target, options);
    }
  );
  await expect(transaction.commit()).rejects.toThrow("commit failed");
  expect(await readFuseFile(base, "/config/first")).toEqual(bytes("original"));
  expect(await readlinkFusePath(base, "/config/link")).toBe("first");
  expect(
    (await readFuseDirectory(base, "/config"))
      .map((entry) => new TextDecoder().decode(entry.name))
      .sort()
  ).toEqual(["first", "link"]);
});

it("cleans a partial native write without changing the destination", async () => {
  const { base, transaction, fs } = await fixture();
  await writeFuseFile(fs, "/config/first", bytes("changed"));
  const write = base.write!.bind(base);
  vi.spyOn(base, "write").mockImplementation(async (ino, fh, offset, value, options) => {
    await write(ino, fh, offset, value.subarray(0, 2), options);
    throw new Error("write failed");
  });
  await expect(transaction.commit()).rejects.toThrow("write failed");
  expect(await readFuseFile(base, "/config/first")).toEqual(bytes("original"));
  expect(
    (await readFuseDirectory(base, "/config")).map((entry) => new TextDecoder().decode(entry.name))
  ).toEqual(["first"]);
});

it("keeps ordinary recursive removal separate from trash", async () => {
  const { base, transaction, fs } = await fixture();
  await mkdirFusePath(base, "/config/remove");
  await writeFuseFile(base, "/config/remove/file", bytes("remove"));
  await removeFusePath(fs, "/config/remove", { recursive: true });
  await transaction.commit();
  await expect(statFusePath(base, "/config/remove")).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFuseFile(base, "/config/first")).toEqual(bytes("original"));
});

it("refuses a parent swapped between overlay lookup and journal acquisition", async () => {
  const { base, transaction, fs } = await fixture();
  await mkdirFusePath(base, "/outside");
  const lookup = base.lookup.bind(base);
  let swapped = false;
  vi.spyOn(base, "lookup").mockImplementation(async (parent, name, options) => {
    const entry = await lookup(parent, name, options);
    if (!swapped && parent === base.root && new TextDecoder().decode(name) === "config") {
      swapped = true;
      await renameFusePath(base, "/config", "/saved");
      await renameFusePath(base, "/outside", "/config");
    }
    return entry;
  });
  await expect(writeFuseFile(fs, "/config/secret", bytes("secret"))).rejects.toMatchObject({
    code: "EAGAIN"
  });
  await transaction.destroy();
  expect(await readFuseDirectory(base, "/config")).toEqual([]);
});

it("restores mode-only changes when a later publication fails", async () => {
  const { base, transaction, fs } = await fixture();
  await setattrFusePath(base, "/config/first", { mode: 0o640 });
  await setattrFusePath(fs, "/config/first", { mode: 0o600 });
  await writeFuseFile(fs, "/config/later", bytes("later"));
  vi.spyOn(base, "rename").mockRejectedValue(new Error("publication failed"));
  await expect(transaction.commit()).rejects.toThrow("publication failed");
  expect((await statFusePath(base, "/config/first")).mode! & 0o7777).toBe(0o640);
});

it("restores a partially removed directory after a removal failure", async () => {
  const { base, transaction, fs } = await fixture();
  // Exercise recursive unlink rollback without the optional atomic tree removal.
  Object.defineProperty(base, "removeTree", { value: undefined });
  await mkdirFusePath(base, "/config/remove");
  await writeFuseFile(base, "/config/remove/file", bytes("keep on failure"));
  await removeFusePath(fs, "/config/remove", { recursive: true });
  const remove = base.unlink!.bind(base);
  let failed = false;
  vi.spyOn(base, "unlink").mockImplementation(async (parent, name, options) => {
    await remove(parent, name, options);
    if (!failed && new TextDecoder().decode(name) === "file") {
      failed = true;
      throw new Error("removal failed after effect");
    }
  });
  await expect(transaction.commit()).rejects.toThrow("removal failed after effect");
  expect(await readFuseFile(base, "/config/remove/file")).toEqual(bytes("keep on failure"));
});

it("does not interpret inherited error codes as missing journal entries", async () => {
  const { base, fs } = await fixture();
  const failure = new Error("lookup denied");
  Object.setPrototypeOf(failure, Object.assign(Object.create(Error.prototype), { code: "ENOENT" }));
  vi.spyOn(base, "lookup").mockRejectedValue(failure);
  await expect(writeFuseFile(fs, "/config/first", bytes("changed"))).rejects.toBe(failure);
});

it("commits every concurrently staged child of a shared parent", async () => {
  const { base, transaction, fs } = await fixture();
  await Promise.all(
    Array.from({ length: 10 }, (_, index) =>
      writeFuseFile(fs, `/config/file${index}`, bytes(`${index}`))
    )
  );
  await transaction.commit();
  for (let index = 0; index < 10; index++) {
    expect(await readFuseFile(base, `/config/file${index}`)).toEqual(bytes(`${index}`));
  }
});

it("keeps staged descendants usable after their parent is renamed", async () => {
  const { base, transaction, fs } = await fixture();
  await renameFusePath(fs, "/config", "/renamed");
  await writeFuseFile(fs, "/renamed/second", bytes("second"));
  await transaction.commit();
  expect(await readFuseFile(base, "/renamed/first")).toEqual(bytes("original"));
  expect(await readFuseFile(base, "/renamed/second")).toEqual(bytes("second"));
  await expect(statFusePath(base, "/config")).rejects.toMatchObject({ code: "ENOENT" });
});

it.each([undefined, false, new Error("directory cleanup failed")])(
  "preserves a directory copy failure when source cleanup rejects with %s",
  async (cleanup) => {
    const base = createMemoryFuseFileSystem();
    onTestFinished(() => base.destroy());
    await mkdirFusePath(base, "/remove");
    await writeFuseFile(base, "/remove/file", bytes("original"));
    const transaction = createConfigTransaction(base);
    await removeFusePath(transaction.fs, "/remove", { recursive: true });
    const primary = new Error("copy failed");
    vi.spyOn(base, "write").mockRejectedValue(primary);
    const releasedir = base.releasedir.bind(base);
    vi.spyOn(base, "releasedir").mockImplementation(async (...args) => {
      await releasedir(...args);
      throw cleanup;
    });
    await expect(transaction.commit()).rejects.toBe(primary);
    await expect(transaction.destroy()).rejects.toBe(cleanup);
  }
);

it("commits changes to a filesystem created through the public SafeFS package", async () => {
  const base = createPublicFileSystem();
  const transaction = createConfigTransaction(base);
  try {
    await writePublicFile(base, "/config.json", bytes("original"));
    expect(await readPublicFile(transaction.fs, "/config.json")).toEqual(bytes("original"));
    await writePublicFile(transaction.fs, "/config.json", bytes("changed"));
    await transaction.commit();
    expect(await readPublicFile(base, "/config.json")).toEqual(bytes("changed"));
  } finally {
    await transaction.destroy();
    await base.destroy();
  }
});
