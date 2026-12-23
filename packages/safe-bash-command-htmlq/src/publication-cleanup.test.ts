import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, FsError } from "@poe-code/safe-fs";
import {
  mkdirFusePath, readFuseFile, statFusePath, writeFuseFile,
  type FuseFileSystem, type FuseInode, type FuseStat
} from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts/command";
import { createHtmlqCommand } from "./command.js";

async function fixture(existing: boolean, publishedCleanup: boolean, targetCleanup: boolean,
  publishFailure?: Error) {
  const core = createMemoryFuseFileSystem();
  await mkdirFusePath(core, "/work");
  if (existing) await writeFuseFile(core, "/work/result", new TextEncoder().encode("old"));
  const parent = await core.lookup(core.root, new TextEncoder().encode("work"));
  const before = existing ? await core.lookup(parent.ino, new TextEncoder().encode("result")) : undefined;
  const publishedError = new FsError("EBUSY", { message: "published lookup cleanup" });
  const targetError = new FsError("EBUSY", { message: "target lookup cleanup" });
  const diagnostics: unknown[] = [];
  const stderr: Uint8Array[] = [];
  const revisions: FuseStat["revision"][] = [];
  const forgotten: FuseInode[] = [];
  let publications = 0;
  let settled = false;
  let publishedReference: FuseInode | undefined;
  let publishedInode: FuseInode | undefined;
  const fs: FuseFileSystem = {
    ...core,
    async publish(...args) {
      publications++;
      try {
        if (publishFailure) throw publishFailure;
        const entry = await core.publish!(...args);
        revisions.push(entry.attr.revision);
        publishedReference = entry.ino;
        publishedInode = entry.ino;
        return entry;
      } finally { settled = true; }
    },
    async forget(ino, count) {
      if (settled) {
        assert.equal(count, 1);
        forgotten.push(ino);
        if (ino === publishedReference) {
          publishedReference = undefined;
          if (publishedCleanup) throw publishedError;
        } else if (ino === parent.ino && targetCleanup) throw targetError;
      }
      await core.forget(ino, count);
    }
  };
  const context: CommandContext = {
    command: "htmlq", args: ["-t", "-o", "result", "p"], cwd: "/work", env: {}, fs,
    signal: new AbortController().signal,
    stdin: (async function* () { yield new TextEncoder().encode("<p>committed</p>"); })(),
    stdout: { async write() { assert.fail("Unexpected stdout"); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    onInternalError(error) { diagnostics.push(error); }
  };
  return { core, context, before, parent, publishedError, targetError, diagnostics, stderr, revisions,
    forgotten, publications: () => publications, publishedInode: () => publishedInode };
}

for (const existing of [false, true]) {
  for (const [publishedCleanup, targetCleanup] of [[true, false], [false, true], [true, true]] as const) {
    test(`htmlq commits ${existing ? "existing" : "new"} output despite cleanup failures: published=${publishedCleanup}, target=${targetCleanup}`, async () => {
      const f = await fixture(existing, publishedCleanup, targetCleanup);
      const result = await createHtmlqCommand().execute(f.context);
      assert.equal(result.exitCode, 0);
      assert.deepEqual(f.stderr, []);
      assert.equal(new TextDecoder().decode(await readFuseFile(f.core, "/work/result")), "committed\n");
      const after = await statFusePath(f.core, "/work/result");
      assert.equal(f.publications(), 1);
      assert.ok(after.revision);
      assert.deepEqual(f.revisions, [after.revision]);
      assert.notEqual(after.revision, f.before?.attr.revision);
      if (f.before) assert.equal(f.publishedInode(), f.before.ino);
      assert.deepEqual(f.forgotten, [f.publishedInode(), ...(f.before ? [f.before.ino] : []), f.parent.ino]);
      assert.deepEqual(f.diagnostics, [
        ...(publishedCleanup ? [f.publishedError] : []), ...(targetCleanup ? [f.targetError] : [])
      ]);
    });
  }

  for (const targetCleanup of [false, true]) {
    test(`htmlq preserves publication failure for ${existing ? "existing" : "new"} output with target cleanup failure=${targetCleanup}`, async () => {
      const primary = new Error("publication failed");
      const f = await fixture(existing, false, targetCleanup, primary);
      await assert.rejects(async () => createHtmlqCommand().execute(f.context), error => {
        if (targetCleanup) {
          assert.ok(error instanceof AggregateError);
          assert.deepEqual(error.errors, [primary, f.targetError]);
        } else assert.equal(error, primary);
        return true;
      });
      assert.equal(f.publications(), 1);
      assert.deepEqual(f.revisions, []);
      assert.deepEqual(f.forgotten, [...(f.before ? [f.before.ino] : []), f.parent.ino]);
      assert.deepEqual(f.diagnostics, []);
      if (f.before) {
        assert.equal(new TextDecoder().decode(await readFuseFile(f.core, "/work/result")), "old");
        assert.equal((await statFusePath(f.core, "/work/result")).revision, f.before.attr.revision);
      } else await assert.rejects(statFusePath(f.core, "/work/result"), { code: "ENOENT" });
    });
  }
}

for (const reporter of ["absent", "throws", "rejects"] as const) {
  test(`committed htmlq output stays successful when the diagnostic hook ${reporter}`, async () => {
    const f = await fixture(false, true, true);
    const context: CommandContext = { ...f.context, onInternalError: reporter === "absent" ? undefined : error => {
      f.diagnostics.push(error);
      if (reporter === "throws") throw new Error("diagnostic failure");
      return Promise.reject(new Error("diagnostic failure"));
    } };
    assert.equal((await createHtmlqCommand().execute(context)).exitCode, 0);
    assert.equal(f.publications(), 1);
    assert.equal(f.revisions.length, 1);
    assert.equal(f.forgotten.length, 2);
    assert.deepEqual(f.diagnostics, reporter === "absent" ? [] : [f.publishedError, f.targetError]);
  });
}
