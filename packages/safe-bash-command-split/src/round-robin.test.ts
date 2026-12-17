import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { readFuseFile, writeFuseFile, linkFusePath } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { files, run } from "./test-helpers.js";

for (const option of ["-u", "--unbuffered"]) test(`round-robin ${option} writes partial records before reading more input`, async () => {
  const fs = createMemoryFuseFileSystem();
  let observed: Record<string, string> = {};
  const input = (async function* () {
    yield Buffer.from("first");
    observed = await files(fs);
    yield Buffer.from("\nsecond\nthird");
  })();
  const result = await run([option, "-n", "r/2"], input, {}, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(observed, { xaa: Buffer.from("first").toString("hex") });
  assert.deepEqual(await files(fs), { xaa: Buffer.from("first\nthird").toString("hex"), xab: Buffer.from("second\n").toString("hex") });
});

test("selected round-robin chunk streams across separators with bounded retention", async () => {
  let output = "", observed = "";
  const input = (async function* () {
    yield Buffer.from("a\0b");
    observed = output;
    yield Buffer.from("c\0d\0e");
  })();
  const result = await run(["-u", "-t", "\\0", "-n", "r/2/2"], input, { limits: { maxBufferBytes: 1, maxChunkBytes: 1 } }, {
    stdout: { async write(bytes) { output += Buffer.from(bytes).toString(); } },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(observed, "b");
  assert.equal(output, "bc\0e");
  assert.deepEqual(await files(result.fs), {});
});

test("round-robin filters start and receive records before EOF", async () => {
  const received: Record<string, string> = {};
  let observed: Record<string, string> = {};
  const input = (async function* () {
    yield Buffer.from("one\ntwo\n");
    await setImmediate();
    observed = { ...received };
    yield Buffer.from("three\nfour");
  })();
  const result = await run(["-u", "-n", "r/2", "--filter=cat"], input, {}, {
    async invoke(command, args, options) {
      assert.equal(command, "sh");
      assert.deepEqual(args, ["-c", "cat"]);
      const name = options!.env!.FILE as string;
      received[name] = "";
      for await (const bytes of options!.stdin!) received[name] += Buffer.from(bytes).toString();
      return { exitCode: 0 };
    },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(observed, { xaa: "one\n", xab: "two\n" });
  assert.deepEqual(received, { xaa: "one\nthree\n", xab: "two\nfour" });
  assert.deepEqual(await files(result.fs), {});
});

test("round-robin streams input larger than its buffer quota", async () => {
  const input = (async function* () { for (let i = 0; i < 20; i++) yield Buffer.from("a\nb\n"); })();
  const result = await run(["-n", "r/2"], input, { limits: { maxBufferBytes: 4 } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await files(result.fs), { xaa: Buffer.from("a\n".repeat(20)).toString("hex"), xab: Buffer.from("b\n".repeat(20)).toString("hex") });
});

test("round-robin filters can stop reading early without stalling other pieces", async () => {
  const received: string[] = [];
  const result = await run(["-u", "-n", "r/2", "--filter=head"], "a\nb\nc\nd\ne", { limits: { maxBufferBytes: 1 } }, {
    async invoke(_command, _args, options) {
      for await (const bytes of options!.stdin!) { received.push(Buffer.from(bytes).toString()); break; }
      return { exitCode: 0 };
    },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(received, ["a", "b"]);
});

test("round-robin filter failures retain their status and cancel sibling filters", async () => {
  let siblingClosed = false;
  const result = await run(["-n", "r/2", "--filter=worker"], "a\nb\nc", {}, {
    async invoke(_command, _args, options) {
      if (options!.env!.FILE === "xab") return { exitCode: 7 };
      try { for await (const bytes of options!.stdin!) { void bytes; } }
      finally { siblingClosed = true; }
      return { exitCode: 0 };
    },
  });
  assert.equal(result.exitCode, 7);
  assert.match(result.stderr, /filter exited with status 7/);
  assert.equal(siblingClosed, true);
});

for (const elide of [false, true]) test(`empty round-robin input respects elision: ${elide}`, async () => {
  const result = await run(["-n", "r/2", ...(elide ? ["-e"] : [])]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await files(result.fs), elide ? {} : { xaa: "", xab: "" });
});

for (const [limits, message] of [
  [{ maxInputBytes: 3 }, "input"],
  [{ maxOutputBytes: 3 }, "output"],
  [{ maxFiles: 1 }, "file"],
  [{ maxSteps: 3 }, "work"],
] as const) test(`round-robin preserves the ${message} quota`, async () => {
  const result = await run(["-e", "-n", "r/2"], "a\nb\nc", { limits });
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes(`${message} limit exceeded`), result.stderr);
});

test("round-robin rejects aliases of input and of a still-open output", async () => {
  for (const aliasInput of [false, true]) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", Buffer.from("a\nb\nc"));
    if (aliasInput) await linkFusePath(fs, "/input", "/xaa");
    else {
      await writeFuseFile(fs, "/xaa", Buffer.from("old"));
      await linkFusePath(fs, "/xaa", "/xab");
    }
    const result = await run(["-n", "r/2", "/input"], "", {}, { fs });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(aliasInput ? "overwrite input" : "aliases an earlier output"), result.stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), "a\nb\nc");
    assert.equal(Buffer.from(await readFuseFile(fs, "/xaa")).toString(), aliasInput ? "a\nb\nc" : "a\n");
  }
});

test("cancellation releases open round-robin files and preserves the abort reason", async t => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const reason = new Error("cancel split");
  let released = 0;
  const release = fs.release;
  t.mock.method(fs, "release", async (...args: Parameters<typeof release>) => { released++; await release(...args); });
  const input = (async function* () {
    yield Buffer.from("a\nb\n");
    controller.abort(reason);
    yield Buffer.from("c");
  })();
  await assert.rejects(run(["-n", "r/2"], input, {}, { fs, signal: controller.signal }), error => error === reason);
  assert.equal(released, 2);
  assert.deepEqual(await files(fs), { xaa: "610a", xab: "620a" });
});

test("balanced chunks retain byte and line boundaries", async () => {
  for (const [mode, expected] of [
    ["2", { xaa: "610a6262", xab: "0a636363" }],
    ["l/2", { xaa: "610a62620a", xab: "636363" }],
  ] as const) {
    const result = await run(["-n", mode], "a\nbb\nccc");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await files(result.fs), expected);
  }
});
