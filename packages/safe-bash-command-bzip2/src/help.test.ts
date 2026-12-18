import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { ByteSource } from "safe-bash-contracts";
import { run } from "./helpers.js";

const stdin: ByteSource = {
  [Symbol.asyncIterator]() { assert.fail("help must not read stdin"); },
};
const fs = new Proxy(createMemoryFuseFileSystem(), {
  get() { assert.fail("help must not access the filesystem"); },
});

// bzip2 1.0.8 usage() writes successful help to stderr.
for (const flag of ["-h", "--help"]) {
  test(`bzip2 ${flag} writes usage only to stderr without opening operands`, async () => {
    const result = await run("bzip2", [flag, "input"], stdin, { fs });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout.length, 0);
    assert.ok(result.stderr.startsWith("Usage: bzip2 "));
  });
}

test("bunzip2 and bzcat share the stderr help path", async () => {
  for (const name of ["bunzip2", "bzcat"]) {
    const result = await run(name, ["--help"], stdin, { fs });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout.length, 0);
    assert.ok(result.stderr.startsWith(`Usage: ${name} `));
  }
});

test("help waits for stderr backpressure", async () => {
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let writes = 0;
  let completed = false;
  const pending = run("bzip2", ["--help"], stdin, {
    fs, stderr: { write() { writes++; return blocked; } },
  }).then(result => { completed = true; return result; });
  try {
    await setImmediate();
    assert.equal(writes, 1);
    assert.equal(completed, false);
  } finally {
    release();
  }
  assert.equal((await pending).exitCode, 0);
});

test("help propagates cancellation while stderr is blocked", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel help");
  const pending = run("bzip2", ["--help"], stdin, {
    fs, signal: controller.signal,
    stderr: { write() { controller.abort(reason); return new Promise<void>(() => {}); } },
  });
  await assert.rejects(pending, error => error === reason);
});

test("help propagates a failed stderr sink without reading operands", async () => {
  const reason = new Error("stderr closed");
  await assert.rejects(run("bzip2", ["--help", "input"], stdin, {
    fs, stderr: { async write() { throw reason; } },
  }), error => error === reason);
});

for (const [name, args] of [
  ["bzip2", ["--help", "--bad", "input"]],
  ["bunzip2", ["--bad", "-h", "input"]],
  ["bzcat", ["-hQ", "input"]],
] as const) {
  test(`${name} stops at help without touching input or creating a codec`, async () => {
    const result = await run(name, args, stdin, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.length, 0);
    assert.ok(result.stderr.startsWith(`Usage: ${name} `));
  });
}

test("bzip2 retains a short-option error before long help", async () => {
  const result = await run("bzip2", ["--help", "-Q"], stdin, { fs });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout.length, 0);
  assert.ok(result.stderr.includes("invalid option -- 'Q'"));
});


test("help explains memory, quiet, verbosity, alias defaults and environment ordering", async () => {
  const result = await run("bzip2", ["--help"], stdin, { fs });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout.length, 0);
  for (const text of [
    "-s, --small", "-q, --quiet", "-v, --verbose", "BZIP2", "BZIP",
    "before command-line arguments", "bunzip2", "bzcat",
  ]) assert.ok(result.stderr.includes(text), text);
});
