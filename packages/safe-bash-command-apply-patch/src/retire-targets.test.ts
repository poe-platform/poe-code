import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { IndexedDocument } from "safe-bash-diff-engine/document";
import { createApplyPatchCommands } from "./index.js";
import { toByteSource } from "safe-bash-contracts";
import { fixture, run, limitDocumentCache } from "./helpers.test-support.js";

for (const lateFailure of [false, true]) test(`retire completed snapshots before the next overlapping plan: late failure=${lateFailure}`, async t => {
  const fs = await fixture({ file: "old\n" });
  const closed = new Set<IndexedDocument>();
  const close = IndexedDocument.prototype.close;
  t.mock.method(IndexedDocument.prototype, "close", async function(this: IndexedDocument) {
    await close.call(this);
    closed.add(this);
  });
  let publications = 0;
  const view = { ...fs, async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {
    if (publications++) assert.equal(closed.size, 2, "retire original and output before publishing the next edit");
    return fs.publish!(...args);
  } };
  try {
    const result = await run("apply_patch", [], { fs: view, commands: createApplyPatchCommands(),
      stdin: `*** Begin Patch\n*** Update File: file\n@@\n-old\n+middle\n*** Update File: file\n@@\n-${lateFailure ? "missing" : "middle"}\n+new\n*** End Patch\n` });
    assert.equal(result.exitCode, lateFailure ? 1 : 0);
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/file")).toString(), lateFailure ? "middle\n" : "new\n");
    assert.equal(publications, lateFailure ? 1 : 2);
    if (lateFailure) assert.match(result.stderr, /expected context not found/);
  } finally { await fs.destroy(); }
});

for (const releaseFailure of [false, true]) for (const lateFailure of [false, true]) {
  test(`retirement preserves cleanup errors and partial publication: release=${releaseFailure}, late=${lateFailure}`, async t => {
    limitDocumentCache(t, 2);
    const initial = "x".repeat(65536) + "\nold\n";
    const fs = await fixture({ file: initial });
    const live = new Set<unknown>();
    let releases = 0, stdout = "", stderr = "";
    const callbacks: (() => void | Promise<void>)[] = [];
    const view = { ...fs,
      async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {
        const entry = await fs.createAnonymous!(...args);
        live.add(entry.fh);
        return entry;
      },
      async release(...args: Parameters<typeof fs.release>) {
        await fs.release(...args);
        if (live.delete(args[1]) && ++releases === 1 && releaseFailure) throw new Error("release failed");
      },
    };
    try {
      const operation = Promise.resolve(createApplyPatchCommands()[0]!.execute({
        command: "apply_patch", args: [], cwd: "/work", env: {}, fs: view,
        signal: new AbortController().signal,
        registerCleanup(callback) { callbacks.push(callback); },
        stdin: toByteSource(`*** Begin Patch\n*** Update File: file\n@@\n-old\n+middle\n*** Update File: file\n@@\n-${lateFailure ? "missing" : "middle"}\n+new\n*** End Patch\n`),
        stdout: { async write(bytes) { stdout += Buffer.from(bytes); } },
        stderr: { async write(bytes) { stderr += Buffer.from(bytes); } },
      }));
      const leaves = (error: unknown): unknown[] => error instanceof AggregateError
        ? error.errors.flatMap(leaves) : [error instanceof Error ? error.message : error];
      if (releaseFailure) await assert.rejects(operation, error => {
        assert.deepEqual(leaves(error), ["release failed"]);
        return true;
      });
      else assert.equal((await operation).exitCode, lateFailure ? 1 : 0);
      assert.ok(releases > 0);
      assert.equal(live.size, 0);
      assert.equal(Boolean(stdout), !lateFailure);
      assert.equal(Boolean(stderr), lateFailure);
      assert.equal(Buffer.from(await readFuseFile(fs, "/work/file")).toString(),
        "x".repeat(65536) + (lateFailure ? "\nmiddle\n" : "\nnew\n"));
      const previousReleases = releases;
      await Promise.allSettled(callbacks.map(callback => Promise.resolve().then(callback)));
      assert.equal(releases, previousReleases, "registered cleanup does not release handles twice");
    } finally { await fs.destroy(); }
  });
}
