import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { FsError } from "../src/contracts/errors.js";
import { mkdirFusePath, removeFusePath, rmdirFusePath } from "../src/fs/fuse-path-mutations.js";
import { resolveFusePath } from "../src/fs/fuse-runtime.js";

test("recursive mkdir stops at a missing root", async () => {
  const raw = createMemoryFuseFileSystem();
  let attempts = 0;
  const fs = { ...raw, async getattr() { throw new FsError(++attempts <= 3 ? "ENOENT" : "EIO"); } };
  await assert.rejects(mkdirFusePath(fs, "missing", { recursive: true }), { code: "ENOENT" });
  assert.equal(attempts, 1);
  await raw.destroy();
});
for (const [cleanup, code, force, path] of [["forget", "EIO", false, "/tree"], ["releasedir", "EIO", false, "/tree"], ["forget", "EIO", true, "/tree/sub"], ["releasedir", "EIO", true, "/tree/sub"], ["forget", "ENOENT", true, "/tree/sub"], ["releasedir", "ENOENT", true, "/tree/sub"]] as const) test(`vanished target preserves ${cleanup} ${code} failure (force=${force})`, async () => {
  const raw = createMemoryFuseFileSystem();
  delete raw.removeTree;
  await mkdirFusePath(raw, "/tree/sub", { recursive: true });
  if (cleanup === "releasedir") await mkdirFusePath(raw, "/tree/sub/child");
  let sub: Parameters<typeof raw.opendir>[0] | undefined;
  const failure = new FsError(code, { message: `${cleanup} failed` });
  const fs = { ...raw,
    async lookup(...args: Parameters<typeof raw.lookup>) { const entry = await raw.lookup(...args); if (new TextDecoder().decode(args[1]) === "sub") sub = entry.ino; return entry; },
    async rmdir(...args: Parameters<NonNullable<typeof raw.rmdir>>) {
      if (cleanup === "forget" && new TextDecoder().decode(args[1]) === "sub") await rmdirFusePath(raw, "/tree/sub");
      return raw.rmdir!(...args);
    },
    async readdir(...args: Parameters<typeof raw.readdir>) {
      if (cleanup === "releasedir" && args[0] === sub) {
        await rmdirFusePath(raw, "/tree/sub/child");
        await rmdirFusePath(raw, "/tree/sub");
        throw new FsError("ENOENT");
      }
      return raw.readdir(...args);
    },
    async forget(...args: Parameters<typeof raw.forget>) { await raw.forget(...args); if (cleanup === "forget" && args[0] === sub) throw failure; },
    async releasedir(...args: Parameters<typeof raw.releasedir>) { await raw.releasedir(...args); if (cleanup === "releasedir" && args[0] === sub) throw failure; },
  };
  await assert.rejects(removeFusePath(fs, path, { recursive: true, force }), error => error === failure);
  await raw.destroy();
});

for (const code of ["EIO", "ENOENT"] as const) test(`forceful removal preserves parent walk cleanup ${code}`, async () => {
  const raw = createMemoryFuseFileSystem();
  await mkdirFusePath(raw, "/tree");
  const failure = new FsError(code, { message: "parent walk cleanup failed" });
  const fs = { ...raw, async forget(...args: Parameters<typeof raw.forget>) { await raw.forget(...args); throw failure; } };
  await assert.rejects(removeFusePath(fs, "/tree/missing/target", { force: true }), error => error === failure);
  await raw.destroy();
});

test("recursive removal rejects an empty non-final page before removing the directory", async () => {
  const raw = createMemoryFuseFileSystem();
  delete raw.removeTree;
  try {
    await mkdirFusePath(raw, "/tree/child", { recursive: true });
    const fs = { ...raw, async readdir() { return { entries: [], eof: false }; } };
    await assert.rejects(removeFusePath(fs, "/tree", { recursive: true }), { code: "EIO" });
    const entry = await resolveFusePath(raw, "/tree");
    await entry.forget();
  } finally { await raw.destroy(); }
});

for (const pathLimits of [{ maxPathBytes: 4 }, { maxPathComponents: 1 }]) {
  test(`mutation honors caller path limits ${JSON.stringify(pathLimits)}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(fs, "/tree");
      await assert.rejects(mkdirFusePath(fs, "/tree/sub", { pathLimits }), { code: "ENAMETOOLONG" });
      await assert.rejects(resolveFusePath(fs, "/tree/sub"), { code: "ENOENT" });
    } finally { await fs.destroy(); }
  });
  test(`traversal honors caller path limits ${JSON.stringify(pathLimits)}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(fs, "/tree/sub", { recursive: true });
      await assert.rejects(resolveFusePath(fs, "/tree/sub", { pathLimits }), { code: "ENAMETOOLONG" });
    } finally { await fs.destroy(); }
  });
}

for (const operation of ["lookup", "opendir", "readdir", "rmdir"] as const) {
  test(`force removal accepts synchronous ${operation} absence before cleanup`, async () => {
    const raw = createMemoryFuseFileSystem();
    delete raw.removeTree;
    try {
      await mkdirFusePath(raw, "/tree/child", { recursive: true });
      let calls = 0;
      const fs = { ...raw, [operation]() { calls++; throw new FsError("ENOENT"); } };
      await removeFusePath(fs, "/tree", { force: true, recursive: true });
      assert.ok(calls > 0);
    } finally { await raw.destroy(); }
  });
}

test("non-force removal preserves missing-parent failure over cleanup failure", async () => {
  const raw = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(raw, "/tree");
    const fs = { ...raw, async forget(...args: Parameters<typeof raw.forget>) { await raw.forget(...args); throw new FsError("EIO"); } };
    await assert.rejects(removeFusePath(fs, "/tree/missing/target"), { code: "ENOENT" });
  } finally { await raw.destroy(); }
});

for (const path of ["/", ".", "./"]) test(`recursive mkdir terminates at missing ${path}`, async () => {
  const raw = createMemoryFuseFileSystem();
  let attempts = 0;
  const failure = new FsError("ENOENT");
  try {
    const fs = { ...raw, async getattr() { if (++attempts > 2) throw new FsError("EIO"); throw failure; } };
    await assert.rejects(mkdirFusePath(fs, path, { recursive: true }), error => error === failure);
    assert.equal(attempts, 1);
  } finally { await raw.destroy(); }
});

test("recursive mkdir preserves cleanup ENOENT after successful traversal", async () => {
  const raw = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(raw, "/tree");
    const failure = new FsError("ENOENT");
    const fs = { ...raw, async forget(...args: Parameters<typeof raw.forget>) { await raw.forget(...args); throw failure; } };
    await assert.rejects(mkdirFusePath(fs, "/tree", { recursive: true }), error => error === failure);
  } finally { await raw.destroy(); }
});
