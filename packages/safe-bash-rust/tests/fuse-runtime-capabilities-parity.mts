import assert from "node:assert/strict";
import { test } from "node:test";
import { FsError } from "../../safe-fs/src/contracts/errors.js";
import type { FuseFileSystem, FuseRemovalContext, FuseStat } from "../../safe-fs/src/contracts/fuse.js";
import { createMemoryFuseFileSystem } from "../../safe-fs/src/fs/memory/index.js";
import { resolveFusePath, writeFuseFile } from "../../safe-fs/src/fs/fuse-runtime.js";
import { mkdirFusePath, removeFusePath, setattrFusePath, symlinkFusePath } from "../../safe-fs/src/fs/fuse-path-mutations.js";

function observe(raw: FuseFileSystem, contexts: FuseRemovalContext[]): FuseFileSystem {
  const result = { ...raw };
  for (const name of ["getattr", "access", "lookup", "opendir", "readdir", "unlink", "rmdir", "removeTree"] as const) {
    const operation = raw[name];
    if (!operation) continue;
    (result as any)[name] = async (...args: any[]) => {
      const context = args.at(-1)?.removal;
      if (context) { assert.equal(context.active, true); contexts.push(context); }
      return (operation as any)(...args);
    };
  }
  result.forget = async (...args) => {
    assert.ok(contexts.every(context => context.active));
    return raw.forget(...args);
  };
  return result;
}

test("recursive mkdir materializes implicit ancestors using observed modes", async () => {
  const raw = createMemoryFuseFileSystem();
  await mkdirFusePath(raw, "/parent/child", { recursive: true });
  await setattrFusePath(raw, "/parent", { mode: 0o750 });
  await setattrFusePath(raw, "/parent/child", { mode: 0o700 });
  await symlinkFusePath(raw, "/parent/child", "/alias");
  const materialized: [string, number][] = [];
  const mark = (attr: FuseStat): FuseStat => ({ ...attr, implicitDirectory: attr.type === "directory" });
  const fs = { ...raw,
    async getattr(...args: Parameters<typeof raw.getattr>) { return mark(await raw.getattr(...args)); },
    async lookup(...args: Parameters<typeof raw.lookup>) { const entry = await raw.lookup(...args); return { ...entry, attr: mark(entry.attr) }; },
    async mkdir(...args: Parameters<NonNullable<typeof raw.mkdir>>) {
      if (args[3]?.materialize) {
        materialized.push([new TextDecoder().decode(args[1]), args[2]]);
        return raw.lookup(args[0], args[1], args[3]);
      }
      return raw.mkdir!(...args);
    },
  };
  assert.equal(await mkdirFusePath(fs, "/alias", { recursive: true, mode: 0o777 }), undefined);
  assert.deepEqual(materialized, [["parent", 0o750], ["child", 0o700]]);
  await raw.destroy();
});

for (const outcome of ["success", "refusal", "cancel", "cleanup"]) test(`native recursive removal and invocation retirement: ${outcome}`, async () => {
  const raw = createMemoryFuseFileSystem();
  await mkdirFusePath(raw, "/parent/child", { recursive: true });
  const contexts: FuseRemovalContext[] = [], signal = new AbortController();
  const observed = observe(raw, contexts);
  let calls = 0;
  const fs = { ...observed,
    async lookup(...args: Parameters<typeof raw.lookup>) { const entry = await observed.lookup(...args); return { ...entry, attr: { ...entry.attr, recursiveRemoval: entry.attr.type === "directory" } }; },
    async removeRecursive(...args: Parameters<NonNullable<typeof raw.removeRecursive>>) {
      calls++;
      const context = args[2]!.removal!; assert.equal(context.active, true); contexts.push(context);
      if (outcome === "refusal") throw new FsError("ENOTSUP");
      if (outcome === "cancel") { signal.abort(); args[2]?.signal?.throwIfAborted(); }
      await raw.rmdir!(...args);
    },
    async opendir(): Promise<never> { assert.fail("native removal must not enumerate"); },
    async removeTree(): Promise<never> { assert.fail("ordinary removal must not become atomic"); },
    async forget(...args: Parameters<typeof raw.forget>) { await observed.forget(...args); if (outcome === "cleanup") throw new FsError("EIO"); },
  };
  const removing = removeFusePath(fs, "/parent/child", { recursive: true, signal: signal.signal });
  if (outcome === "success") await removing;
  else await assert.rejects(removing, outcome === "cancel" ? { name: "AbortError" } : { code: outcome === "refusal" ? "ENOTSUP" : "EIO" });
  assert.equal(calls, 1);
  assert.ok(contexts.length >= 5);
  assert.ok(contexts.every(context => context === contexts[0] && !context.active));
  if (outcome === "refusal" || outcome === "cancel") { const entry = await resolveFusePath(raw, "/parent/child"); await entry.forget(); }
  else await assert.rejects(resolveFusePath(raw, "/parent/child"), { code: "ENOENT" });
  await raw.destroy();
});

test("fallback removal shares context; separate calls get fresh contexts", async () => {
  const raw = createMemoryFuseFileSystem();
  await mkdirFusePath(raw, "/parent/tree/sub", { recursive: true });
  await writeFuseFile(raw, "/parent/tree/sub/file", new TextEncoder().encode("data"));
  const contexts: FuseRemovalContext[] = [], fs = observe(raw, contexts);
  await removeFusePath(fs, "/parent/tree", { recursive: true });
  assert.ok(contexts.length > 10);
  const first = contexts[0]; assert.ok(contexts.every(context => context === first && !context.active));
  contexts.length = 0;
  await removeFusePath(fs, "/parent/missing/child", { force: true });
  assert.ok(contexts.length > 0);
  assert.ok(contexts.every(context => context !== first && !context.active));
  await raw.destroy();
});

test("revision guarded removal remains atomic with native capability", async () => {
  const raw = createMemoryFuseFileSystem(); await mkdirFusePath(raw, "/tree");
  const entry = await resolveFusePath(raw, "/tree"), expected = entry.attr.revision; await entry.forget();
  const contexts: FuseRemovalContext[] = [], observed = observe(raw, contexts);
  let atomic = 0;
  const fs = { ...observed,
    async lookup(...args: Parameters<typeof raw.lookup>) { const entry = await observed.lookup(...args); return { ...entry, attr: { ...entry.attr, recursiveRemoval: true } }; },
    async removeRecursive(): Promise<never> { assert.fail("guarded removal must use the atomic operation"); },
    async removeTree(...args: Parameters<NonNullable<typeof raw.removeTree>>) { atomic++; return observed.removeTree!(...args); },
  };
  await removeFusePath(fs, "/tree", { recursive: true, expected });
  assert.equal(atomic, 1); assert.ok(contexts.every(context => !context.active));
  await assert.rejects(resolveFusePath(raw, "/tree"), { code: "ENOENT" });
  await raw.destroy();
});
