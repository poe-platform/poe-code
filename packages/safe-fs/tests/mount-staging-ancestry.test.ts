import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { readFuseFile, writeFuseFile, resolveFusePublicationTarget, resolveFusePath, readFuseDirectory } from "../src/fs/fuse-runtime.js";
import { mkdirFusePath, renameFusePath, symlinkFusePath, linkFusePath, setattrFusePath } from "../src/fs/fuse-path-mutations.js";
import { toByteSource } from "../src/contracts/io.js";
import { fuseCommitGuard } from "../src/fs/fuse-atomic.js";

for (const nested of [false, true]) for (const race of ["none", "ancestor", "symlink", "abort", "guard", ...(nested ? ["outer"] as const : [])] as const) {
  test(`mixed skills mounts preserve conditional publication: nested=${nested}, race=${race}`, async () => {
    const root = createMemoryFuseFileSystem(), skills = createMemoryFuseFileSystem();
    if (nested) await mkdirFusePath(root, "/skills");
    const writable = nested ? createMemoryFuseFileSystem() : root;
    await mkdirFusePath(writable, "/work"); await writeFuseFile(writable, "/work/target", Uint8Array.of(1));
    await writeFuseFile(skills, "/SKILL.md", Uint8Array.of(7));
    const controller = new AbortController(), stopped = new Error("execution ended");
    const publish = writable.publish!.bind(writable); let publications = 0;
    writable.publish = async (...args) => {
      publications++;
      if (race === "ancestor" || race === "symlink") {
        await renameFusePath(writable, "/work", "/old");
        if (race === "symlink") await symlinkFusePath(writable, "/old", "/work"); else await mkdirFusePath(writable, "/work");
      }
      if (race === "outer") { await renameFusePath(root, "/skills", "/old-skills"); await mkdirFusePath(root, "/skills"); }
      if (race === "abort") controller.abort(stopped);
      return publish(...args);
    };
    const mounted = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false },
      { path: "/skills/.system", core: skills, readOnly: true }, ...(nested ? [{ path: "/skills/user", core: writable, readOnly: false }] : [])]);
    const fs = scopeFuseFileSystem(mounted, () => {}, controller.signal);
    const path = `${nested ? "/skills/user" : ""}/work/target`;
    await assert.rejects(writeFuseFile(fs, "/skills/.system/SKILL.md", Uint8Array.of(8)), { code: "EROFS" });
    const target = await resolveFusePublicationTarget(fs, path), before = target.entry!;
    const fh = await fs.open(before.ino);
    try {
      const options = {
        expected: before.attr.revision!, ancestors: target.ancestors,
        [fuseCommitGuard]: () => { if (race === "guard") throw stopped; },
      };
      const publication = fs.publish!(target.parent, target.name, toByteSource(Uint8Array.of(9)), options);
      if (race === "none") {
        const result = await publication;
        assert.deepEqual(await readFuseFile(writable, "/work/target"), Uint8Array.of(9));
        assert.deepEqual(await fs.read(before.ino, fh, 0n, 1), Uint8Array.of(1));
        const published = await fs.lookup(target.parent, target.name);
        assert.equal(published.ino, result.ino);
        await fs.forget(published.ino, 1);
        await fs.forget(result.ino, 1);
      } else {
        await assert.rejects(publication, ["ancestor", "symlink", "outer"].includes(race) ? { code: "EAGAIN" } : error => error === stopped);
        const old = race === "ancestor" || race === "symlink" ? "/old" : "/work";
        assert.deepEqual(await readFuseFile(writable, `${old}/target`), Uint8Array.of(1));
      }
      assert.equal(publications, race === "guard" ? 0 : 1);
      const directory = race === "ancestor" || race === "symlink" ? "/old" : "/work";
      assert.deepEqual((await readFuseDirectory(writable, directory)).map(entry => new TextDecoder().decode(entry.name)), ["target"]);
      assert.deepEqual(await readFuseFile(skills, "/SKILL.md"), Uint8Array.of(7));
    } finally {
      await fs.release(before.ino, fh); await target.forget(); await fs.destroy(); await mounted.destroy();
      if (nested) await writable.destroy(); await root.destroy(); await skills.destroy();
    }
  });
}

test("mount writable roots retain authority and reject writes through other mounts", async () => {
  const root = createMemoryFuseFileSystem(), child = createMemoryFuseFileSystem();
  await mkdirFusePath(root, "/work"); await mkdirFusePath(root, "/outside"); await writeFuseFile(root, "/outside/file", Uint8Array.of(1));
  const mounted = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/work/child", core: child, readOnly: true }]);
  const grant = await resolveFusePath(mounted, "/work");
  const fs = scopeFuseFileSystem(mounted, () => {}, new AbortController().signal, { writableRoots: [{ ino: grant.ino, ancestors: grant.ancestors }] });
  try {
    await writeFuseFile(fs, "/work/allowed", Uint8Array.of(2));
    await assert.rejects(writeFuseFile(fs, "/outside/file", Uint8Array.of(3)), { code: "EACCES" });
    await assert.rejects(linkFusePath(fs, "/outside/file", "/work/link"), { code: "EACCES" });
    await assert.rejects(setattrFusePath(fs, "/outside/file", { mode: 0o777 }), { code: "EACCES" });
    await assert.rejects(writeFuseFile(fs, "/work/child/file", Uint8Array.of(3)), { code: "EROFS" });
    await renameFusePath(root, "/work", "/old"); await mkdirFusePath(root, "/work");
    await assert.rejects(writeFuseFile(fs, "/work/file", Uint8Array.of(3)), { code: "EACCES" });
    assert.deepEqual(await readFuseDirectory(child, "/"), []);
    assert.deepEqual(await readFuseFile(root, "/outside/file"), Uint8Array.of(1));
    assert.deepEqual(await readFuseDirectory(root, "/work"), []);
  } finally { await fs.destroy(); await grant.forget(); await mounted.destroy(); await root.destroy(); await child.destroy(); }
});

test("synthetic mount ancestry refuses guarded publication before producer acquisition", async () => {
  const root = createMemoryFuseFileSystem(), child = createMemoryFuseFileSystem();
  const fs = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/missing/child", core: child, readOnly: false }]);
  const target = await resolveFusePublicationTarget(fs, "/missing/child/file"); let acquired = false;
  try {
    await assert.rejects(fs.publish!(target.parent, target.name, (async function* () { acquired = true; yield Uint8Array.of(1); })(), {
      expected: null, ancestors: target.ancestors,
    }), { code: "ENOTSUP" });
    assert.equal(acquired, false); assert.deepEqual(await readFuseDirectory(child, "/"), []);
  } finally { await target.forget(); await fs.destroy(); await root.destroy(); await child.destroy(); }
});
