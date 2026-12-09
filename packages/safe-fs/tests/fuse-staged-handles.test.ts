import { expect, test } from "vitest";
import type { FuseFileSystem } from "../src/contracts/fuse.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { openFuseFile, readFuseFile, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { objectPublicationFixture } from "./helpers/object-publication.js";

const bytes = (value: string) => new TextEncoder().encode(value);

async function fixture() {
  const result = await objectPublicationFixture(false, 8);
  const { fs } = result, fileInfo = fs.fileInfo!, getattr = fs.getattr, lookup = fs.lookup;
  // Weaken the fixture's advertised guarantee. These tests exercise caller and
  // wrapper behavior, not a remote provider's ability to perform an atomic CAS.
  fs.fileInfo = async (...args) => ({ ...await fileInfo(...args), publication: "staged" });
  fs.getattr = async (...args) => ({ ...await getattr(...args), atomicPublication: false });
  fs.lookup = async (...args) => { const entry = await lookup(...args); return { ...entry, attr: { ...entry.attr, atomicPublication: false } }; };
  delete fs.publish;
  return result;
}

for (const wrapper of ["direct", "scope", "device", "mount", "overlay", "readonly", "quota"] as const) {
  test(`${wrapper} forwards staged handle metadata without advertising atomic publication`, async () => {
    const { fs } = await fixture(), lower = createMemoryFuseFileSystem();
    const view: FuseFileSystem = wrapper === "scope" ? scopeFuseFileSystem(fs, () => {}, new AbortController().signal)
      : wrapper === "device" ? createDeviceFuseFileSystem(fs)
      : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: fs, readOnly: false }])
      : wrapper === "overlay" ? createOverlayFuseFileSystem({ upper: fs, lower })
      : wrapper === "readonly" ? createReadOnlyFuseFileSystem(fs)
      : wrapper === "quota" ? createQuotaFuseFileSystem(fs, { maxBytes: 32 }) : fs;
    try {
      const file = await openFuseFile(view, "/file", { flag: "r" });
      try {
        expect((await view.fileInfo!(file.ino, file.fh)).publication).toBe("staged");
        expect((await view.getattr(file.ino, file.fh)).atomicPublication).toBe(false);
        expect(await view.read(file.ino, file.fh, 0n, 8)).toEqual(bytes("original"));
      } finally { await file.release(); }
    } finally { if (view !== fs) await view.destroy(); await lower.destroy(); }
  });
}

for (const flag of ["w", "a"] as const) for (const failure of ["producer", "abort", "none"] as const) {
  test(`staged ${flag} write preserves private cleanup with ${failure}`, async () => {
    const { fs, namespace, events } = await fixture();
    const controller = new AbortController(), view = createDeviceFuseFileSystem(fs);
    const input = (async function* () {
      yield bytes("new");
      expect(await readFuseFile(namespace, "/file")).toEqual(bytes("original"));
      if (failure === "producer") throw false;
      if (failure === "abort") controller.abort(false);
    })();
    try {
      const operation = writeFuseFile(view, "/file", input, { flag, signal: controller.signal });
      if (failure === "none") {
        await operation;
        expect(await readFuseFile(namespace, "/file")).toEqual(bytes(flag === "a" ? "originalnew" : "new"));
        expect(events.publications).toBe(1);
      } else {
        await expect(operation).rejects.toBe(false);
        expect(await readFuseFile(namespace, "/file")).toEqual(bytes("original"));
        expect(events.publications).toBe(0);
      }
    } finally { await view.destroy(); }
  });
}

test("quota retains staged read generations after another handle publishes", async () => {
  const { fs } = await fixture(), quota = createQuotaFuseFileSystem(fs, { maxBytes: 20 });
  const reader = await openFuseFile(quota, "/file", { flag: "r" });
  const writer = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite" });
  try {
    await quota.write!(writer.ino, writer.fh, 8n, bytes("grow"));
    await quota.flush!(writer.ino, writer.fh);
    expect(await quota.read(reader.ino, reader.fh, 0n, 8)).toEqual(bytes("original"));
    await expect(writeFuseFile(quota, "/extra", bytes("x"))).rejects.toMatchObject({ code: "ENOSPC" });
    await reader.release();
    await writeFuseFile(quota, "/extra", bytes("released"));
    expect(await readFuseFile(quota, "/extra")).toEqual(bytes("released"));
  } finally { await reader.release(); await writer.release(); await quota.destroy(); }
});
