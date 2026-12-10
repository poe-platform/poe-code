import { linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { CommandContext } from "safe-bash-contracts/command";

import { htmlq } from "./command.js";
import { publishStagedHtmlq } from "./staged-output.js";

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/result", new TextEncoder().encode("old"));
  const controller = new AbortController();
  const errors: Uint8Array[] = [];
  let writes = 0, active = 0, peak = 0, published = 0;
  let onWrite: (() => void | Promise<void>) | undefined;
  const core = fs;
  const guarded = { ...core,
    async publish(...args: Parameters<NonNullable<typeof core.publish>>) {
      const [parent, name, source, options] = args;
      const observed = (async function* () {
        for await (const bytes of source) {
          assert.ok(bytes.buffer.byteLength <= 16384);
          active += bytes.byteLength; peak = Math.max(peak, active); writes++;
          const owned = bytes.slice();
          try {
            await new Promise<void>(resolve => setImmediate(resolve));
            await onWrite?.();
            assert.deepEqual(bytes, owned);
            yield bytes;
          } finally { active -= bytes.byteLength; }
        }
      })();
      const result = await core.publish!(parent, name, observed, options);
      published++;
      return result;
    }
  };
  const context = {
    command: "htmlq", args: [], cwd: "/work", env: {}, fs: guarded,
    signal: controller.signal,
    stdin: (async function* () {
      const chunk = new TextEncoder().encode(`<p>${"x".repeat(4096)}</p>`);
      for (let index = 0; index < 32; index++) yield chunk;
    })(),
    stdout: { async write() { throw new Error("Unexpected stdout"); } },
    stderr: { async write(bytes: Uint8Array) { errors.push(bytes.slice()); } }
  } as unknown as CommandContext;
  return { fs, context, controller, errors,
    inspect: () => ({ writes, active, peak, published }),
    onWrite(callback: () => void | Promise<void>) { onWrite = callback; }
  };
}

test("retained staging publishes htmlq output with bounded awaited writes and preserved identity", async () => {
  const f = await fixture();
  const before = await statFusePath(f.fs, "/work/result");
  const result = await htmlq(f.context, { selector: "p", text: true, output: "result" });
  assert.equal(result.exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(f.fs, "/work/result")), `${"x".repeat(4096)}\n`.repeat(32));
  assert.equal((await statFusePath(f.fs, "/work/result")).ino, before.ino);
  assert.ok(f.inspect().writes > 32);
  assert.ok(f.inspect().peak <= 16384);
  assert.equal(f.inspect().active, 0);
  assert.equal(f.inspect().published, 1);
  assert.deepEqual((await readFuseDirectory(f.fs, "/work")).map(entry => new TextDecoder().decode(entry.name)), ["result"]);
});

for (const failure of ["abort", "write", "conflict", "limit"] as const) {
  test(`retained staging cleans up and preserves the destination on ${failure}`, async () => {
    const f = await fixture();
    const reason = new Error("injected staging failure");
    let changed = false;
    f.onWrite(async () => {
      if (changed) return;
      changed = true;
      if (failure === "abort") f.controller.abort(reason);
      if (failure === "write") throw reason;
      if (failure === "conflict") await writeFuseFile(f.fs, "/work/result", new TextEncoder().encode("concurrent"));
    });
    const run = htmlq(f.context, { selector: "p", text: true, output: "result", ...(failure === "limit" ? { limits: { outputBytes: 5000 } } : {}) });
    if (failure === "abort" || failure === "write") await assert.rejects(run, error => error === reason);
    else assert.equal((await run).exitCode, 1);
    assert.equal(new TextDecoder().decode(await readFuseFile(f.fs, "/work/result")), failure === "conflict" ? "concurrent" : "old");
    assert.equal(f.inspect().published, 0);
    assert.deepEqual((await readFuseDirectory(f.fs, "/work")).map(entry => new TextDecoder().decode(entry.name)), ["result"]);
  });
}

test("staging consumes reused output chunks one at a time, independent of output size", async () => {
  const f = await fixture();
  let produced = 0, retired = false;
  async function* source() {
    const chunk = new Uint8Array(16384);
    try {
      for (let index = 0; index < 128; index++) {
        assert.equal(f.inspect().writes, produced);
        assert.equal(f.inspect().active, 0);
        chunk.fill(index);
        produced++;
        yield chunk;
      }
    } finally { retired = true; }
  }
  await publishStagedHtmlq(f.context.fs, "/work/result", source(), f.controller.signal);
  assert.ok(retired);
  assert.equal(produced, 128);
  assert.equal(f.inspect().peak, 16384);
  const output = await readFuseFile(f.fs, "/work/result");
  assert.equal(output.length, 128 * 16384);
  for (let index = 0; index < output.length; index++) assert.equal(output[index], Math.floor(index / 16384));
});

test("publication preserves source failure and releases retained targets", async () => {
  const f = await fixture();
  const primary = new Error("source");
  async function* source() { yield new Uint8Array([1]); throw primary; }
  await assert.rejects(publishStagedHtmlq(f.context.fs, "/work/result", source(), f.controller.signal), error => error === primary);
  assert.equal(new TextDecoder().decode(await readFuseFile(f.fs, "/work/result")), "old");
  assert.deepEqual(f.inspect(), { writes: 1, active: 0, peak: 1, published: 0 });
});

test("staging reads aliased input before replacing bytes without breaking hardlinks", async () => {
  const f = await fixture();
  await writeFuseFile(f.fs, "/work/result", new TextEncoder().encode("<p>aliased</p>"));
  await linkFusePath(f.fs, "/work/result", "/work/input");
  const result = await htmlq(f.context, { selector: "p", text: true, filename: "input", output: "result" });
  assert.equal(result.exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(f.fs, "/work/input")), "aliased\n");
  assert.equal((await statFusePath(f.fs, "/work/input")).ino, (await statFusePath(f.fs, "/work/result")).ino);
});

test("staging creates absent outputs and publishes an empty projection", async () => {
  const f = await fixture();
  const result = await htmlq(f.context, { selector: "missing", output: "new" });
  assert.equal(result.exitCode, 0);
  assert.equal((await readFuseFile(f.fs, "/work/new")).length, 0);
  assert.equal(f.inspect().writes, 0);
  assert.equal(f.inspect().published, 1);
});

test("retained staging accepts relative dot components in output operands", async () => {
  const f = await fixture();
  const result = await htmlq(f.context, { selector: "missing", output: "./result" });
  assert.equal(result.exitCode, 0);
  assert.equal((await readFuseFile(f.fs, "/work/result")).length, 0);
});
