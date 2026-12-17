import { writeFuseFile, type FuseRevision } from "@poe-code/safe-fs/core";
import assert from "node:assert/strict";
import test from "node:test";
import { type FuseFileSystem, createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { FsError, toByteSource } from "safe-bash-contracts";
import { Budget, inspect } from "./shared.js";

for (const scenario of ["unversioned-changed", "always-unsupported-changed", "short", "stale", "error", "cancel", "return", "opaque", "unversioned", "same-length-write",
  "unsupported-guard", "unsupported-changed", "unsupported-cancel-before", "unsupported-cancel-after", "lost-guard", "denied-guard"] as const) {
  test(`retained block source retires handles: ${scenario}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", new Uint8Array([65, 66, 67]));
    const controller = new AbortController();
    const reason = new Error("injected failure");
    let closed = 0, reads = 0, guards = 0;
    const revisions = new WeakMap<FuseRevision, FuseRevision>();
    const core = fs;
    const view: FuseFileSystem = {
      ...core,
      async lookup(...args) {
        const entry = await core.lookup(...args);
        if (!scenario.startsWith("unversioned")) return entry;
        const { revision: ignoredRevision, ...attr } = entry.attr;
        return { ...entry, attr };
      },
      async getattr(...args) {
        const [ino, fh, options] = args, expected = options?.expected;
        if (expected && scenario === "always-unsupported-changed") throw new FsError("ENOTSUP");
        const attr = await core.getattr(ino, fh, { ...options, ...(expected ? { expected: revisions.get(expected) ?? expected } : {}) });
        if (expected) {
          guards++;
          if (scenario === "denied-guard") throw new FsError("EACCES");
          if (scenario.startsWith("unsupported-") || scenario === "lost-guard" && reads) {
            if (scenario === "unsupported-cancel-before" || scenario === "unsupported-cancel-after" && reads) controller.abort(reason);
            if (scenario !== "unsupported-cancel-after" || reads) throw new FsError("ENOTSUP");
          }
        }
        if (scenario.startsWith("unversioned")) {
          assert.equal(expected, undefined);
          const { revision: ignoredRevision, ...stat } = attr;
          return stat;
        }
        if (scenario === "opaque" && attr.revision) {
          const revision = {} as FuseRevision;
          revisions.set(revision, attr.revision);
          return { ...attr, revision };
        }
        return scenario === "stale" && reads ? { ...attr, size: 4n } : attr;
      },
      async read(ino, fh, position, length, options) {
        reads++;
        if (scenario === "error") throw reason;
        if (scenario === "cancel") controller.abort(reason);
        const bytes = await core.read(ino, fh, position, Math.min(length, 1), options);
        if ((scenario === "same-length-write" || scenario.endsWith("-changed")) && reads === 1)
          await writeFuseFile(core, "/file", new Uint8Array([88, 89, 90]));
        return bytes;
      },
      async release(...args) { closed++; await core.release(...args); },
    };
    const budget = new Budget({
      command: "diff", args: [], cwd: "/", env: {}, fs: view, stdin: toByteSource(""),
      signal: controller.signal, stdout: { async write() {} }, stderr: { async write() {} },
    }, {});
    await inspect(budget, "/file");
    const source = budget.diffSource("/file");
    const consume = async () => {
      const bytes: number[] = [];
      for await (const block of source) bytes.push(...block);
      return bytes;
    };
    if (scenario.startsWith("unversioned") || scenario === "always-unsupported-changed" || scenario === "unsupported-guard" || scenario === "unsupported-changed" || scenario === "lost-guard") {
      await assert.rejects(consume(), /revision guards/u);
      if (scenario !== "lost-guard") assert.equal(reads, 0, "unverifiable bytes must not be read");
    } else if (scenario === "return") {
      assert.deepEqual((await source.next()).value, new Uint8Array([65]));
      await source.return(undefined);
    } else if (scenario === "stale" || scenario === "same-length-write" || scenario.endsWith("-changed")) await assert.rejects(consume(), /changed while reading/u);
    else if (scenario === "denied-guard") await assert.rejects(consume(), { code: "EACCES" });
    else if (scenario === "error" || scenario === "cancel" || scenario === "unsupported-cancel-before" || scenario === "unsupported-cancel-after") await assert.rejects(consume(), error => error === reason);
    else assert.deepEqual(await consume(), [65, 66, 67]);
    assert.equal(closed, 1);
    if (scenario === "unsupported-guard") assert.equal(guards, 1, "unsupported revision guards must not fall back to unguarded reads");
    await budget.close();
  });
}

test("cancellation drains an admitted retained read before closing its handle", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new Uint8Array([65]));
  const controller = new AbortController();
  let release!: (bytes: Uint8Array) => void;
  let started!: () => void;
  const entered = new Promise<void>(resolve => { started = resolve; });
  let closed = false;
  const core = fs;
  const view: FuseFileSystem = {
    ...core,
    read: () => new Promise<Uint8Array>(resolve => { release = resolve; started(); }),
    async release(...args) { closed = true; await core.release(...args); },
  };
  const budget = new Budget({
    command: "diff", args: [], cwd: "/", env: {}, fs: view, stdin: toByteSource(""),
    signal: controller.signal, stdout: { async write() {} }, stderr: { async write() {} },
  }, {});
  await inspect(budget, "/file");
  const source = budget.diffSource("/file");
  const pending = source.next();
  await entered;
  const reason = new Error("cancel read");
  controller.abort(reason);
  assert.equal(closed, false);
  release(new Uint8Array([65]));
  await assert.rejects(pending, error => error === reason);
  assert.equal(closed, true);
  await budget.close();
});
