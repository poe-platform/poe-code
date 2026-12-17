import { resolveFusePath, type FuseInode, symlinkFusePath, readFuseDirectory, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import assert from "node:assert/strict";
import test from "node:test";
import { Budget } from "safe-bash-diff-engine/shared";
import { contents, filesystem, storageBudget, replacement, run } from "./helpers.test.js";

for (const input of ["./changes", "nested/../changes", "/work/nested/../changes"]) {
  for (const dryRun of [false, true]) test(`patch retains identity for dot-segment input ${input} dry=${dryRun}`, async () => {
    const fs = await filesystem({ target: "old\n", changes: replacement, "nested/sentinel": "untouched\n" });
    const core = fs, retained = await resolveFusePath(core, "/work/changes");
    const reads: FuseInode[] = [];
    const observed = new Proxy(core, { get(target, property) {
      if (property === "open") return async (...args: Parameters<typeof core.open>) => {
        reads.push(args[0]); return target.open(...args);
      };
      if (property === "read") return async (...args: Parameters<typeof core.read>) => {
        assert.ok(args[3] <= 65536); return target.read(...args);
      };
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const result = await run("patch", ["-i", input, ...(dryRun ? ["--dry-run"] : [])], { fs, fuse: observed });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(reads[0], retained.ino);
    await retained.forget();
    assert.equal(await contents(fs, "target"), dryRun ? "old\n" : "new\n");
    assert.equal(await contents(fs, "changes"), replacement);
    assert.equal(await contents(fs, "nested/sentinel"), "untouched\n");
  });
}

test("patch input dot segments do not hide a symlink ancestor", async () => {
  const fs = await filesystem({ target: "old\n", changes: replacement, "nested/sentinel": "untouched\n" });
  await symlinkFusePath(fs, "nested", "/work/link");
  const result = await run("patch", ["-i", "link/../changes"], { fs });
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /symlink paths are unsupported/u);
  assert.equal(await contents(fs, "target"), "old\n");
});

for (const transport of ["plain", "mail", "crlf"]) test(`patch stages ${transport} input without a whole-file loader or line array`, async t => {
  storageBudget(t, 2);
  const count = 1600;
  const fs = await filesystem({ target: "old\n".repeat(count) });
  t.mock.method(Budget.prototype, "read", () => { assert.fail("whole-file patch read"); });
  t.mock.method(Budget.prototype, "split", () => { assert.fail("whole-file patch split"); });
  let spills = 0, completed = false;
  const core = fs, anonymous = core.createAnonymous!.bind(core);
  t.mock.method(core as Required<typeof core>, "createAnonymous", async (...args: Parameters<typeof anonymous>) => {
    const entry = await anonymous(...args);
    if (!completed) spills++;
    return entry;
  });
  const result = await run("patch", ["--quiet"], { fs, input: {
    async *[Symbol.asyncIterator]() {
      const encoder = new TextEncoder();
      const encode = (text: string) => encoder.encode(transport === "crlf" ? text.replaceAll("\n", "\r\n") : text);
      if (transport === "mail") yield encode("From: sender\nSubject: change\n\n");
      yield encode(`--- target\n+++ target\n@@ -1,${count} +1,${count} @@\n`);
      const reused = encode("-old\n");
      for (let index = 0; index < count; index++) yield reused;
      reused.set(encode("+new\n"));
      for (let index = 0; index < count; index++) yield reused;
      reused.fill(0);
      if (transport === "mail") yield encode("-- \nsignature\n");
      completed = true;
    },
  } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await contents(fs, "target"), "new\n".repeat(count));
  assert.ok(spills > 0);
  assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => new TextDecoder().decode(entry.name)), ["target"]);
});

for (const failure of ["write", "cancel"]) test(`staged patch input closes producer and storage after ${failure}`, async t => {
  storageBudget(t, 2);
  const fs = await filesystem({ target: "old\n" });
  const controller = new AbortController();
  const reason = new Error("patch input storage stopped");
  let opened = 0, closed = 0, writes = 0, producerClosed = false;
  const core = fs, anonymous = core.createAnonymous!.bind(core), write = core.write!.bind(core), release = core.release.bind(core);
  const scratch = new Set<Awaited<ReturnType<typeof anonymous>>["fh"]>();
  t.mock.method(core as Required<typeof core>, "createAnonymous", async (...args: Parameters<typeof anonymous>) => {
    const entry = await anonymous(...args); opened++; scratch.add(entry.fh);
    return entry;
  });
  t.mock.method(core as Required<typeof core>, "write", async (...args: Parameters<typeof write>) => {
    if (scratch.has(args[1])) {
        assert.ok(args[3].length <= 16384); writes++;
        if (failure === "write") throw reason;
        controller.abort(reason);
    }
    return write(...args);
  });
  t.mock.method(core, "release", async (...args: Parameters<typeof release>) => {
    if (scratch.delete(args[1])) closed++;
    return release(...args);
  });
  try {
    const result = await run("patch", [], { fs, signal: controller.signal, input: {
      async *[Symbol.asyncIterator]() {
        const block = new Uint8Array(16384).fill(10);
        try { for (let index = 0; index < 30; index++) yield block; }
        finally { producerClosed = true; }
      },
    } });
    assert.notEqual(result.exitCode, 0);
  } catch (error) {
    assert.equal(failure, "cancel"); assert.equal(error, reason);
  }
  assert.ok(writes > 0); assert.equal(closed, opened); assert.ok(producerClosed);
  assert.equal(await contents(fs, "target"), "old\n");
  assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => new TextDecoder().decode(entry.name)), ["target"]);
});

test("patch file ingestion uses retained reads and detects changes before publication", async () => {
  const fs = await filesystem({ target: "old\n", patch: replacement });
  const core = fs, retained = await resolveFusePath(core, "/work/patch");
  let reads = 0;
  const observed = new Proxy(core, { get(target, key) {
    if (key === "read") return async (...args: Parameters<typeof core.read>) => {
      const bytes = await target.read(...args);
      if (args[0] === retained.ino) {
        reads++;
        await writeFuseFile(fs, "/work/patch", new TextEncoder().encode(replacement + "\n"));
      }
      return bytes;
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const result = await run("patch", ["-i", "patch"], { fs, fuse: observed });
  await retained.forget();
  assert.equal(result.exitCode, 2); assert.match(result.stderr, /input changed/u); assert.equal(reads, 1);
  assert.equal(await contents(fs, "target"), "old\n");
});
