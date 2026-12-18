import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, type FuseFileSystem } from "safe-bash-contracts";
import { helloMember, run } from "./test-helpers.js";

for (const flag of ["-l", "-dc"]) {
  for (const abort of [false, true]) {
    test(`gzip ${flag} retires operands after a pending broken pipe, abort=${abort}`, async t => {
      const memory = createMemoryFuseFileSystem();
      t.after(() => memory.destroy());
      await writeFuseFile(memory, "/a.gz", helloMember);
      await writeFuseFile(memory, "/b.gz", helloMember);
      let lookups = 0, forgets = 0, opens = 0, releases = 0, reads = 0, writes = 0;
      const fs: FuseFileSystem = { ...memory,
        async lookup(...args) { const entry = await memory.lookup(...args); lookups++; return entry; },
        async forget(ino, count) { forgets += count; return memory.forget(ino, count); },
        async open(...args) { const handle = await memory.open(...args); opens++; return handle; },
        async release(...args) { releases++; return memory.release(...args); },
        async read(...args) { reads++; return memory.read(...args); },
      };
      const controller = new AbortController();
      const reason = new Error("caller cancelled");
      let rejectWrite!: (reason: unknown) => void;
      const pending = new Promise<void>((_resolve, reject) => { rejectWrite = reject; });
      let wrote!: () => void;
      const writing = new Promise<void>(resolve => { wrote = resolve; });
      const result = run("gzip", [flag, "a.gz", "b.gz"], undefined, {
        fs, signal: controller.signal,
        stdout: { async write() { writes++; wrote(); await pending; } },
      });
      const completed = abort ? assert.rejects(result, error => error === reason) : result;
      await writing;
      assert.equal(opens, 1);
      assert.ok(reads > 0);
      const readsBeforeFailure = reads;
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(reads, readsBeforeFailure, "pending output must apply backpressure");
      assert.equal(opens, 1);
      if (abort) controller.abort(reason);
      rejectWrite(new FsError("EPIPE"));
      await completed;
      if (!abort) {
        const output = await result;
        assert.equal(output.exitCode, 141);
        assert.equal(output.stderr, "");
      }
      assert.equal(writes, 1);
      assert.equal(opens, 1, "later operands must not be opened");
      assert.equal(reads, readsBeforeFailure, "closed output must stop source consumption");
      assert.equal(releases, opens, "opened sources must be retired exactly once");
      assert.ok(lookups >= 2, "both operands must have been planned");
      assert.equal(forgets, lookups, "all planned operands must be retired");
    });
  }

  test(`gzip ${flag} continues after ordinary invalid input`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/bad.gz", Buffer.from("invalid gzip"));
    await writeFuseFile(fs, "/good.gz", helloMember);
    const result = await run("gzip", [flag, "bad.gz", "good.gz"], undefined, { fs });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("bad.gz: not in gzip format"), result.stderr);
    if (flag === "-dc") assert.equal(result.stdout.toString(), "hello\n");
    else assert.ok(result.stdout.toString().includes("good\n"), result.stdout.toString());
  });
}
