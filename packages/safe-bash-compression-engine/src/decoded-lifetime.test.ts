import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource, type CommandContext, type FuseFileHandle, type FuseFileSystem, type FuseInode } from "safe-bash-contracts";
import { decodedContext } from "./decoded-input.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

for (const mode of ["auto", "raw"] as const) for (const outcome of ["success", "source", "abort", "limit", "write", "write-error"] as const) {
  if (mode === "raw" && ["limit", "write", "write-error"].includes(outcome)) continue;
  test(`${mode} destruction drains admitted ${outcome} without replacing its reason`, async () => {
    const core = createMemoryFuseFileSystem();
    const bytes = new TextEncoder().encode("admission");
    await writeFuseFile(core, "/a", bytes);
    const entered = deferred(), resume = deferred();
    const reason = new Error(outcome);
    const controller = new AbortController();
    const handles = new Set<FuseFileHandle>();
    const references = new Map<FuseInode, number>();
    let reserved = 0, reservations = 0, releases = 0, reads = 0, writes = 0, stages = 0;
    const fs: FuseFileSystem = {
      ...core,
      async lookup(...args) {
        const entry = await core.lookup(...args);
        references.set(entry.ino, (references.get(entry.ino) ?? 0) + 1);
        return entry;
      },
      async forget(ino, count) {
        const remaining = (references.get(ino) ?? 0) - count;
        assert.ok(remaining >= 0, "references retire once");
        if (remaining) references.set(ino, remaining); else references.delete(ino);
        return core.forget(ino, count);
      },
      async open(...args) {
        const fh = await core.open(...args);
        handles.add(fh);
        return fh;
      },
      async createAnonymous(...args) {
        const file = await core.createAnonymous!(...args);
        stages++;
        handles.add(file.fh);
        references.set(file.ino, 1);
        return file;
      },
      async release(ino, fh, options) {
        assert.ok(handles.delete(fh), "handles retire once");
        return core.release(ino, fh, options);
      },
      async read(...args) {
        reads++;
        if (reads === 1 && outcome !== "write" && outcome !== "write-error") {
          entered.resolve();
          await resume.promise;
          if (outcome === "source") throw reason;
        }
        return core.read(...args);
      },
      async write(...args) {
        writes++;
        if (outcome === "write" || outcome === "write-error") {
          entered.resolve();
          await resume.promise;
          if (outcome === "write-error") throw reason;
        }
        return core.write!(...args);
      },
    };
    const context: CommandContext = {
      command: "zcmp", args: [], fs, cwd: "/", env: {}, stdin: toByteSource(""),
      signal: controller.signal, stdout: { async write() {} }, stderr: { async write() {} },
      memoryBudget: {
        reserve(size) {
          reservations++;
          reserved += size;
          let released = false;
          return () => {
            assert.equal(released, false, "reservations retire once");
            released = true;
            reserved -= size;
            releases++;
          };
        },
      },
    };
    const decoded = decodedContext(context, outcome === "limit" ? { maxDecodedBytes: 1 } : {}, () => mode);
    const lookup = () => decoded.fs.lookup(decoded.fs.root, new TextEncoder().encode("a"));
    const pending = Promise.allSettled(mode === "raw" ? [readFuseFile(decoded.fs, "/a")] : [lookup(), lookup()]);
    let destroyed = false;
    try {
      await entered.promise;
      const closing = decoded.fs.destroy();
      assert.equal(decoded.fs.destroy(), closing, "repeat destruction shares completion");
      void closing.then(() => { destroyed = true; });
      await assert.rejects(lookup(), { code: "EBADF" });
      assert.equal(destroyed, false, "destruction waits for the non-cooperative backend");
      assert.ok(handles.size > 0);
      assert.ok(reserved > 0);
      assert.equal(reads, 1, "same-path lookups share one decode");
      if (outcome === "abort") controller.abort(reason);
      resume.resolve();
      await closing;
      assert.equal(handles.size, 0);
      assert.equal(references.size, 0);
      assert.equal(reserved, 0);
      assert.equal(releases, reservations);
      const results = await pending;
      for (const result of results) {
        if (outcome === "source" || outcome === "abort" || outcome === "write-error") {
          assert.equal(result.status, "rejected");
          if (result.status === "rejected") assert.equal(result.reason, reason);
        } else if (outcome === "limit") {
          assert.equal(result.status, "rejected");
          if (result.status === "rejected") assert.equal(result.reason.code, "EFBIG");
        } else if (result.status === "rejected") {
          assert.equal(result.reason.code, "EBADF", "closing may retire a successful lookup receipt");
        }
      }
      assert.equal(destroyed, true);
      assert.equal(stages, mode === "raw" ? 0 : 1);
      const completedWrites = writes;
      await assert.rejects(lookup(), { code: "EBADF" });
      assert.equal(writes, completedWrites, "no cache writes survive destruction");
      assert.deepEqual(await readFuseFile(core, "/a"), bytes, "the borrowed source stays usable");
    } finally {
      resume.resolve();
      await pending;
      await decoded.fs.destroy();
      await core.destroy();
    }
  });
}
