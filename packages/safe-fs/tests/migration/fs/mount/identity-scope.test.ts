import { expect, onTestFinished, test } from "vitest";
import type { FuseFileSystem } from "../../../../src/contracts/fuse.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../../src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../../../../src/fs/overlay/index.js";
import { createReadOnlyFuseFileSystem } from "../../../../src/fs/readonly/index.js";
import { compareFuseInodes } from "../../../../src/fs/fuse-identity.js";
import { readFuseFile, resolveFusePath, writeFuseFile } from "../../../../src/fs/fuse-runtime.js";
import { linkFusePath } from "../../../../src/fs/fuse-path-mutations.js";

const bytes = new TextEncoder().encode("identity sentinel");
function own(fs: FuseFileSystem = createMemoryFuseFileSystem()) {
  onTestFinished(() => fs.destroy());
  return fs;
}

test("retained memory identity is store-specific and follows hardlinks through readonly mounts", async () => {
  const left = own(), right = own();
  await writeFuseFile(left, "/file", bytes); await linkFusePath(left, "/file", "/alias");
  await writeFuseFile(right, "/file", bytes);
  const readonly = own(createReadOnlyFuseFileSystem(left));
  const mount = own(createMountFuseFileSystem([{ path: "/", core: readonly, readOnly: false }]));
  const first = await resolveFusePath(left, "/file"), alias = await resolveFusePath(mount, "/alias"), other = await resolveFusePath(right, "/file");
  try {
    expect(await compareFuseInodes(left, first.ino, mount, alias.ino, {})).toBe(true);
    expect(await compareFuseInodes(left, first.ino, right, other.ino, {})).toBe(false);
    await expect(mount.open(alias.ino, { access: "write" })).rejects.toMatchObject({ code: "EROFS" });
  } finally { await first.forget(); await alias.forget(); await other.forget(); }
});

for (const difference of ["same", "different", "missing"] as const) test(`unregistered ${difference} metadata never grants cross-provider identity authority`, async () => {
  const first = own(), second = own();
  await writeFuseFile(first, "/file", bytes); await writeFuseFile(second, "/file", bytes);
  const original = await resolveFusePath(first, "/file"), peer = await resolveFusePath(second, "/file");
  const attr = { ...original.attr };
  if (difference === "different") attr.ino = (attr.ino ?? 0n) + 1n;
  if (difference === "missing") { delete attr.ino; delete attr.dev; delete attr.identityDomain; }
  const untrusted: FuseFileSystem = { ...second, getattr: async () => attr };
  delete untrusted.sameInode;
  try {
    expect(await compareFuseInodes(first, original.ino, untrusted, peer.ino, {})).toBeUndefined();
    expect(await compareFuseInodes(untrusted, peer.ino, first, original.ino, {})).toBeUndefined();
    expect(await readFuseFile(first, "/file")).toEqual(bytes);
    expect(await readFuseFile(second, "/file")).toEqual(bytes);
  } finally { await original.forget(); await peer.forget(); }
});

test("overlay copy-up changes storage identity through mounted views", async () => {
  const lower = own(), upper = own();
  await writeFuseFile(lower, "/file", bytes);
  const overlay = own(createOverlayFuseFileSystem({ upper, lower }));
  const mount = own(createMountFuseFileSystem([{ path: "/", core: own(createReadOnlyFuseFileSystem(overlay)), readOnly: false }]));
  const original = await resolveFusePath(lower, "/file"), before = await resolveFusePath(mount, "/file");
  try { expect(await compareFuseInodes(lower, original.ino, mount, before.ino, {})).toBe(true); }
  finally { await before.forget(); }
  await writeFuseFile(overlay, "/file", Uint8Array.of(33), { flag: "a" });
  const changed = await resolveFusePath(mount, "/file"), backing = await resolveFusePath(upper, "/file");
  try {
    expect(await compareFuseInodes(lower, original.ino, mount, changed.ino, {})).toBe(false);
    expect(await compareFuseInodes(upper, backing.ino, mount, changed.ino, {})).toBe(true);
    expect(await readFuseFile(lower, "/file")).toEqual(bytes);
  } finally { await original.forget(); await changed.forget(); await backing.forget(); }
});
