import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { fuseCommitGuard } from "../src/fs/fuse-atomic.js";
import { readFuseFile, resolveFusePublicationTarget, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { mkdirFusePath, removeFusePath, rmdirFusePath } from "../src/fs/fuse-path-mutations.js";
import { toByteSource } from "../src/contracts/io.js";

for (const absent of [false, true]) for (const race of ["none", "before", "stream", "replace"] as const) {
  test(`foreign mounted entry guards are checked before and at publication: absent=${absent}, race=${race}`, async () => {
    const source = createMemoryFuseFileSystem(), target = createMemoryFuseFileSystem();
    const fs = createMountFuseFileSystem([{ path: "/", core: source, readOnly: false }, { path: "/target", core: target, readOnly: false }]);
    if (!absent) await writeFuseFile(source, "/source", Uint8Array.of(1));
    await writeFuseFile(target, "/file", Uint8Array.of(2));
    const from = await resolveFusePublicationTarget(fs, "/source"), to = await resolveFusePublicationTarget(fs, "/target/file");
    let acquired = false, checks = 0;
    try {
      if (race === "before") await writeFuseFile(source, "/source", Uint8Array.of(3));
      const options = {
        expected: to.entry!.attr.revision!,
        entries: [{ parent: from.parent, name: from.name, expected: from.entry?.attr.revision ?? null }],
        [fuseCommitGuard]: () => { checks++; },
      };
      const publication = fs.publish!(to.parent, to.name, {
        async *[Symbol.asyncIterator]() {
          acquired = true;
          yield Uint8Array.of(4);
          if (race === "replace" && !absent) await removeFusePath(source, "/source");
          if (race === "stream" || race === "replace") await writeFuseFile(source, "/source", Uint8Array.of(3));
        },
      }, options);
      if (race === "none") {
        const entry = await publication;
        await fs.forget(entry.ino, 1);
      } else await assert.rejects(publication, { code: "EAGAIN" });
      assert.equal(acquired, race !== "before");
      assert.ok(checks > 0);
      assert.deepEqual(await readFuseFile(target, "/file"), Uint8Array.of(race === "none" ? 4 : 2));
    } finally { await from.forget(); await to.forget(); await fs.destroy(); await source.destroy(); await target.destroy(); }
  });
}

for (const unsupported of ["source", "target"] as const) {
  test(`foreign mounted entry guards refuse a ${unsupported} without synchronous inspection`, async () => {
    const source = createMemoryFuseFileSystem(), target = createMemoryFuseFileSystem();
    const fs = createMountFuseFileSystem([
      { path: "/", core: unsupported === "source" ? { ...source } : source, readOnly: false },
      { path: "/target", core: unsupported === "target" ? { ...target } : target, readOnly: false },
    ]);
    const from = await resolveFusePublicationTarget(fs, "/source"), to = await resolveFusePublicationTarget(fs, "/target/file");
    let acquired = false;
    try {
      await assert.rejects(fs.publish!(to.parent, to.name, { async *[Symbol.asyncIterator]() { acquired = true; yield Uint8Array.of(1); } }, {
        expected: null, entries: [{ parent: from.parent, name: from.name, expected: null }],
      }), { code: "ENOTSUP" });
      assert.equal(acquired, false);
    } finally { await from.forget(); await to.forget(); await fs.destroy(); await source.destroy(); await target.destroy(); }
  });
}

test("foreign mounted removals cannot become observation-only publication guards", async () => {
  const source = createMemoryFuseFileSystem(), target = createMemoryFuseFileSystem();
  const fs = createMountFuseFileSystem([{ path: "/", core: source, readOnly: false }, { path: "/target", core: target, readOnly: false }]);
  await writeFuseFile(source, "/source", Uint8Array.of(1));
  const from = await resolveFusePublicationTarget(fs, "/source"), to = await resolveFusePublicationTarget(fs, "/target/file");
  try {
    await assert.rejects(fs.publish!(to.parent, to.name, toByteSource(Uint8Array.of(2)), {
      expected: null, remove: [{ parent: from.parent, name: from.name, expected: from.entry!.attr.revision! }],
    }), { code: "ENOTSUP" });
    assert.deepEqual(await readFuseFile(source, "/source"), Uint8Array.of(1));
    await assert.rejects(readFuseFile(target, "/file"), { code: "ENOENT" });
  } finally { await from.forget(); await to.forget(); await fs.destroy(); await source.destroy(); await target.destroy(); }
});

test("foreign absent-entry guards reject an unlinked source parent", async () => {
  const source = createMemoryFuseFileSystem(), target = createMemoryFuseFileSystem();
  const fs = createMountFuseFileSystem([{ path: "/", core: source, readOnly: false }, { path: "/target", core: target, readOnly: false }]);
  await mkdirFusePath(source, "/dir");
  const from = await resolveFusePublicationTarget(fs, "/dir/source"), to = await resolveFusePublicationTarget(fs, "/target/file");
  try {
    await rmdirFusePath(source, "/dir");
    await assert.rejects(fs.publish!(to.parent, to.name, toByteSource(Uint8Array.of(2)), {
      expected: null, entries: [{ parent: from.parent, name: from.name, expected: null }],
    }), { code: "EAGAIN" });
    await assert.rejects(readFuseFile(target, "/file"), { code: "ENOENT" });
  } finally { await from.forget(); await to.forget(); await fs.destroy(); await source.destroy(); await target.destroy(); }
});
