import { expect, test, onTestFinished } from "vitest";
import { objectPublicationFixture as fixture } from "./helpers/object-publication.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { openFuseFile, readFuseFile, writeFuseFile, statFusePath } from "../src/fs/fuse-runtime.js";
import { toByteSource } from "../src/contracts/io.js";
const bytes = (value: string) => new TextEncoder().encode(value);
const text = (value: Uint8Array) => new TextDecoder().decode(value);

test("scope and readonly preserve conditional reads without restoring write authority", async () => {
  const { fs: backend, events } = await fixture(false, 4);
  const controller = new AbortController(); let charges = 0;
  const scoped = scopeFuseFileSystem(backend, () => { charges++; }, controller.signal);
  const fs = createReadOnlyFuseFileSystem(scoped);
  onTestFinished(async () => { await fs.destroy(); await scoped.destroy(); });
  await expect(openFuseFile(fs, "/file", { flag: "r", access: "write" })).rejects.toMatchObject({ code: "EROFS" });
  expect(events.acquired).toBe(0);
  const file = await openFuseFile(fs, "/file", { flag: "r" });
  expect(await fs.fileInfo!(file.ino, file.fh)).toMatchObject({ publication: "conditional", seekable: true });
  expect(text(await fs.read(file.ino, file.fh, 0n, 3))).toBe("ori");
  await expect(fs.write!(file.ino, file.fh, 0n, bytes("!"))).rejects.toMatchObject({ code: "EROFS" });
  const before = charges; controller.abort(false);
  expect(await Promise.allSettled([fs.getattr(file.ino, file.fh)])).toEqual([{ status: "rejected", reason: false }]);
  expect(charges).toBe(before);
  await file.release(); expect(events.publications).toBe(0);
});

test("mixed device mounts retain the publication profile only on acquired object handles", async () => {
  const { fs: backend, events } = await fixture(false, 4);
  const root = createMemoryFuseFileSystem(); await writeFuseFile(root, "/native", bytes("n"));
  const mount = createMountFuseFileSystem([
    { path: "/", core: root, readOnly: false },
    { path: "/objects", core: backend, readOnly: false },
    { path: "/readonly", core: backend, readOnly: true },
  ]);
  const fs = createDeviceFuseFileSystem(mount);
  onTestFinished(async () => { await fs.destroy(); await mount.destroy(); await root.destroy(); });
  for (const path of ["/native", "/dev/null", "/readonly/file"]) {
    const file = await openFuseFile(fs, path, { flag: "r" });
    expect((await fs.fileInfo!(file.ino, file.fh)).publication).toBe(path === "/readonly/file" ? "conditional" : undefined);
    await file.release();
  }
  const acquired = events.acquired;
  await expect(openFuseFile(fs, "/readonly/file", { flag: "r", access: "write" })).rejects.toMatchObject({ code: "EROFS" });
  expect(events.acquired).toBe(acquired);
  const controller = new AbortController();
  const file = await openFuseFile(fs, "/objects/file", { flag: "r", access: "readwrite", signal: controller.signal });
  controller.abort(false);
  expect((await fs.fileInfo!(file.ino, file.fh)).publication).toBe("conditional");
  await fs.write!(file.ino, file.fh, 0n, bytes("!")); await fs.flush!(file.ino, file.fh);
  expect(text(await fs.read(file.ino, file.fh, 0n, 1))).toBe("!");
  await file.release();
});

test("readonly root mount retains conditional publication information on reads", async () => {
  const { fs: backend } = await fixture(false, 4);
  const fs = createMountFuseFileSystem([{ path: "/", core: backend, readOnly: true }]);
  onTestFinished(() => fs.destroy());
  const file = await openFuseFile(fs, "/file", { flag: "r" });
  expect((await fs.fileInfo!(file.ino, file.fh)).publication).toBe("conditional");
  await expect(fs.write!(file.ino, file.fh, 0n, bytes("!"))).rejects.toMatchObject({ code: "EROFS" });
  await file.release();
});

test("quota meters repeated private growth and shrink across conditional publication", async () => {
  const { fs: backend, namespace, events } = await fixture(false, 12);
  await writeFuseFile(namespace, "/other", bytes("original"));
  const fs = createQuotaFuseFileSystem(backend, { maxBytes: 17 });
  onTestFinished(() => fs.destroy());
  const file = await openFuseFile(fs, "/file", { flag: "r", access: "readwrite" });
  expect((await fs.fileInfo!(file.ino, file.fh)).publication).toBe("conditional");
  await fs.write!(file.ino, file.fh, 8n, bytes("!"));
  await expect(fs.write!(file.ino, file.fh, 9n, bytes("?"))).rejects.toMatchObject({ code: "ENOSPC" });
  expect(events.publications).toBe(0);
  await fs.flush!(file.ino, file.fh);
  await fs.setattr!(file.ino, { size: 8n }, file.fh); await fs.flush!(file.ino, file.fh);
  await fs.write!(file.ino, file.fh, 8n, bytes("?")); await file.release();
  expect(text(await readFuseFile(namespace, "/file"))).toBe("original?");
});

test.each([false, true])("quota releases reservations after failed release, committed=%s", async committed => {
  const { fs: backend, namespace, events } = await fixture(false, 12, store => {
    if (committed) {
      const acquire = store.acquireVersion;
      store.acquireVersion = async (...args) => {
        const version = await acquire(...args);
        return { ...version, async close() { await version.close(); throw 0; } };
      };
    } else store.publishVersion = async () => { throw 0; };
  });
  await writeFuseFile(namespace, "/other", bytes("original"));
  const fs = createQuotaFuseFileSystem(backend, { maxBytes: 18 });
  onTestFinished(() => fs.destroy());
  const file = await openFuseFile(fs, "/file", { flag: "r", access: "write" });
  await fs.write!(file.ino, file.fh, 8n, bytes("!"));
  const closing = file.release();
  expect(await Promise.allSettled([closing])).toEqual([{ status: "rejected", reason: 0 }]);
  expect(file.release()).toBe(closing);
  expect((await statFusePath(namespace, "/file")).size).toBe(committed ? 9n : 8n);
  const other = await statFusePath(fs, "/other");
  const replacement = await fs.publish!(fs.root, bytes("other"), toByteSource(new Uint8Array(committed ? 9 : 10)), { expected: other.revision! });
  await fs.forget(replacement.ino, 1);
  await expect(fs.publish!(fs.root, bytes("extra"), toByteSource(bytes("!")), { expected: null })).rejects.toMatchObject({ code: "ENOSPC" });
  expect(events.publications).toBe(committed ? 1 : 0);
});

test.each(["cancelled", "backend-error", "success"] as const)("quota retains private reservations until a %s shrink settles", async outcome => {
  let failShrink = true;
  const controller = new AbortController(), reason = outcome === "cancelled" ? false : new Error("shrink failed");
  const { fs: backend, namespace, events } = await fixture(false, 12);
  await writeFuseFile(namespace, "/other", bytes("original"));
  const set = backend.setattr!;
  backend.setattr = (ino, changes, fh, controls) => {
    if (changes.size === 8n && failShrink && outcome !== "success") {
      failShrink = false;
      if (outcome === "cancelled") controller.abort(reason);
      return Promise.reject(reason);
    }
    return set(ino, changes, fh, controls);
  };
  const fs = createQuotaFuseFileSystem(backend, { maxBytes: 17 });
  onTestFinished(() => fs.destroy());
  const file = await openFuseFile(fs, "/file", { flag: "r", access: "write" });
  await fs.write!(file.ino, file.fh, 8n, bytes("!"));
  const result = await Promise.allSettled([fs.setattr!(file.ino, { size: 8n }, file.fh, { signal: controller.signal })]);
  expect(result).toEqual([outcome === "success" ? { status: "fulfilled", value: expect.objectContaining({ size: 8n }) } : { status: "rejected", reason }]);
  expect((await fs.getattr(file.ino, file.fh)).size).toBe(outcome === "success" ? 8n : 9n);
  expect((await statFusePath(namespace, "/file")).size).toBe(8n);
  expect(events.publications).toBe(0);
  const other = await statFusePath(fs, "/other");
  try {
    const publishing = fs.publish!(fs.root, bytes("other"), toByteSource(new Uint8Array(9)), { expected: other.revision! });
    if (outcome === "success") { const published = await publishing; await fs.forget(published.ino, 1); }
    else await expect(publishing).rejects.toMatchObject({ code: "ENOSPC" });
  } finally { await file.release(); }
  expect((await statFusePath(namespace, "/file")).size + (await statFusePath(namespace, "/other")).size).toBe(17n);
});

test("synced growth transfers its reservation to the namespace without double charging", async () => {
  const { fs: backend, namespace } = await fixture(false, 12);
  await writeFuseFile(namespace, "/other", bytes("original"));
  const fs = createQuotaFuseFileSystem(backend, { maxBytes: 18 });
  onTestFinished(() => fs.destroy());
  const file = await openFuseFile(fs, "/file", { flag: "r", access: "write" });
  await fs.write!(file.ino, file.fh, 8n, bytes("!")); await fs.flush!(file.ino, file.fh);
  const other = await statFusePath(fs, "/other");
  const published = await fs.publish!(fs.root, bytes("other"), toByteSource(new Uint8Array(9)), { expected: other.revision! });
  await fs.forget(published.ino, 1);
  await expect(fs.write!(file.ino, file.fh, 9n, bytes("?"))).rejects.toMatchObject({ code: "ENOSPC" });
  await file.release();
  expect((await statFusePath(namespace, "/file")).size + (await statFusePath(namespace, "/other")).size).toBe(18n);
});
