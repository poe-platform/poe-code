import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Interpreter } from "safe-bash-query-engine/interpreter";
import { run } from "./test-helpers.js";

const input = '{"x":"a","ok":true}\n{"x":"b","ok":true}\n';

for (const filter of [".x", "select(.ok) | .x", ".x, empty"]) {
  for (const unbuffered of [false, true]) {
    test(`${filter} awaits publication (unbuffered=${unbuffered})`, async t => {
      const evaluated: unknown[] = [];
      const original = Interpreter.prototype.tryRunSync;
      t.mock.method(Interpreter.prototype, "tryRunSync", function (this: Interpreter, ...args: Parameters<typeof original>) {
        evaluated.push(structuredClone(args[1]));
        return original.apply(this, args);
      });
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const writes: string[] = [];
      let start!: () => void;
      let release!: () => void;
      const started = new Promise<void>(resolve => { start = resolve; });
      const pending = new Promise<void>(resolve => { release = resolve; });
      const execution = run(["-re", ...(unbuffered ? ["--unbuffered"] : []), filter], input, {}, {
        fs,
        stdout: { write(bytes) {
          writes.push(new TextDecoder().decode(bytes));
          start();
          return writes.length === 1 ? pending : Promise.resolve();
        } },
      });
      try {
        await started;
        const buffered = !unbuffered && filter !== ".x, empty";
        assert.deepEqual(writes, [buffered ? "a\nb\n" : "a\n"]);
        assert.equal(evaluated.length, buffered ? 2 : 1, "next input must wait for publication");
      } finally { release(); }
      const result = await execution;
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(writes.join(""), "a\nb\n");
    });
  }
}

for (const completion of ["reject", "abort"] as const) {
  test(`unbuffered output stops input on sink ${completion}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const controller = new AbortController();
    let release!: () => void;
    let reject!: (error: Error) => void;
    let start!: () => void;
    const pending = new Promise<void>((resolve, fail) => { release = resolve; reject = fail; });
    const started = new Promise<void>(resolve => { start = resolve; });
    const failure = new Error("sink stopped");
    let pulls = 0;
    let closed = false;
    const writes: string[] = [];
    async function* source() {
      try {
        pulls++;
        yield new TextEncoder().encode(input);
        pulls++;
        yield new TextEncoder().encode('{"x":"c"}\n');
      } finally { closed = true; }
    }
    const execution = run(["-r", "--unbuffered", ".x"], source(), {}, {
      fs, signal: controller.signal,
      stdout: { write(bytes) {
        writes.push(new TextDecoder().decode(bytes));
        start();
        return pending;
      } },
    });
    const settlement = assert.rejects(execution, error => error === failure);
    try {
      await started;
      assert.deepEqual(writes, ["a\n"]);
      assert.equal(pulls, 1);
    } finally {
      if (completion === "abort") controller.abort(failure);
      else reject(failure);
    }
    await settlement;
    release();
    assert.equal(pulls, 1);
    assert.equal(closed, true);
    assert.deepEqual(writes, ["a\n"]);
  });
}

test("unbuffered survives asynchronous argument loading", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/arg", new TextEncoder().encode("value"));
  const writes: string[] = [];
  const result = await run(["--rawfile", "unused", "/arg", "-r", "--unbuffered", ".x"], input, {}, {
    fs, stdout: { async write(bytes) { writes.push(new TextDecoder().decode(bytes)); } },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(writes, ["a\n", "b\n"]);
});

for (const [limit, value] of [["maxResults", 1], ["maxOutputBytes", 3], ["maxSteps", 1]] as const) {
  test(`unbuffered preserves ${limit}`, async () => {
    const result = await run(["-r", "--unbuffered", ".x"], input, { limits: { [limit]: value } });
    assert.equal(result.exitCode, 5);
    assert.ok(result.stderr.includes(`${limit} limit exceeded`), result.stderr);
    assert.equal(result.stdout, limit === "maxSteps" ? "" : "a\n");
  });
}

test("buffered raw output retains bounded staging across a large input chunk", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const value = "x".repeat(1000);
  const writes: Uint8Array[] = [];
  const result = await run(["-r", ".x"], (JSON.stringify({ x: value }) + "\n").repeat(100), {}, {
    fs, stdout: { async write(bytes) { writes.push(bytes); } },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(Buffer.concat(writes).toString(), (value + "\n").repeat(100));
  assert.ok(writes.some(bytes => bytes.byteLength > 1001), "buffered results should share writes");
  assert.ok(writes.every(bytes => bytes.byteLength <= 64 * 1024), "staging must remain bounded");
});
