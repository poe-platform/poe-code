import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { proxyFs, run } from "./helpers.js";

for (const previous of [[], ["one"], ["-f", "names"]]) {
  test(`filename lists stop at the entry limit after ${JSON.stringify(previous)}`, async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/names", Buffer.from("one\n"));
    await writeFuseFile(memory, "/one", Buffer.from("hello\n"));
    const completedList = previous[0] === "-f";
    const fs = proxyFs(memory, { async lookup(...args: Parameters<typeof memory.lookup>) {
      const name = new TextDecoder().decode(args[1]);
      assert.ok(name === "names" || (completedList && name === "one"), "must not look up targets from an unadmitted list");
      return memory.lookup(...args);
    } });
    let pulls = 0;
    let closed = false;
    const stdin = (async function* () {
      try {
        pulls++;
        yield Buffer.from(previous.length ? "two\n" : "one\ntwo\n");
        pulls++;
        throw new Error("list tail consumed");
      } finally { closed = true; }
    })();
    const result = await run([...previous, "-f", "-"], { limits: { maxEntries: 1, maxOutputBytes: 64 } }, { fs, stdin });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, completedList ? "one: ASCII text\n" : "");
    assert.equal(result.stderr, "file: entry limit exceeded\n");
    assert.ok(result.stdoutBytes.length + result.stderrBytes.length <= 64);
    assert.equal(pulls, 1);
    assert.equal(closed, true);
  });
}

test("filename lists decode split UTF-8 and newlines, including an unterminated name", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/café", new Uint8Array());
  await writeFuseFile(fs, "/☕", new Uint8Array());
  for (const ending of ["", "\n"]) {
    const bytes = Buffer.from(`café\n☕${ending}`);
    for (let split = 1; split < bytes.length; split++) {
      const stdin = (async function* () { yield bytes.subarray(0, split); yield bytes.subarray(split); })();
      const result = await run(["-f", "-"], { limits: { maxEntries: 2 } }, { fs, stdin });
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "café: empty\n☕:   empty\n");
    }
  }
});

test("an unterminated final name and empty lines count toward the entry limit", async () => {
  const fs = proxyFs(createMemoryFuseFileSystem(), { async lookup() { assert.fail("must not look up target files"); } });
  for (const list of ["one\ntwo", "\n\n"]) {
    const result = await run(["-f", "-"], { limits: { maxEntries: 1 } }, { fs, stdin: toByteSource(list) });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "file: entry limit exceeded\n");
  }
});

test("filename lists retain byte limits and close the source on failure", async () => {
  for (const [limits, diagnostic] of [
    [{ maxInputBytes: 3 }, "input"],
    [{ maxArgumentBytes: 8 }, "argument"],
  ] as const) {
    let closed = false;
    const stdin = (async function* () {
      try { yield Buffer.from("one\n"); assert.fail("must not read beyond the byte limit"); }
      finally { closed = true; }
    })();
    const result = await run(["-f", "-"], { limits }, { stdin });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, `file: ${diagnostic} limit exceeded\n`);
    assert.equal(closed, true);
  }
});

test("filename lists reject invalid and incomplete UTF-8", async () => {
  for (const tail of [Buffer.from([0x80]), Buffer.from([0xc3]), Buffer.from([0xc3, 0x0a])]) {
    const stdin = (async function* () { yield Buffer.from("one\n"); yield tail; })();
    const result = await run(["-f", "-"], {}, { stdin });
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "file: filename list must contain UTF-8 names\n");
  }
});

test("filename lists preserve cancellation and close the source", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel filename list");
  let closed = false;
  const stdin = (async function* () {
    try {
      yield Buffer.from("one\n");
      controller.abort(reason);
      yield Buffer.from("two\n");
      assert.fail("must stop after cancellation");
    } finally { closed = true; }
  })();
  await assert.rejects(run(["-f", "-"], {}, { stdin, signal: controller.signal }), error => error === reason);
  assert.equal(closed, true);
});
