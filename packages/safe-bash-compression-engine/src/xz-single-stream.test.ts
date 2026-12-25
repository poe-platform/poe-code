import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { planOperands } from "./files.js";
import { runOperand } from "./operand.js";
import { createOptionsParser, formats } from "./options.js";
import { DecodedBudget, transform } from "./stream.js";

// Recorded native XZ streams for "first\n" and "next\n". GNU XZ --single-stream
// returns success and only "first\n" for their concatenation, including repeats.
const first = Buffer.from("/Td6WFoAAATm1rRGAgAhAQwAAACPmEGcAQAFZmlyc3QKAAAASSUjpAqKAooAAR4GwS+kHR+2830BAAAAAARZWg==", "base64");
const following = Buffer.from("/Td6WFoAAATm1rRGAgAhAQwAAACPmEGcAQAEbmV4dAoAAAAAIAgPXOgpEI8AAR0FuC2Arx+2830BAAAAAARZWg==", "base64");
const parse = createOptionsParser([{ ...formats.xz, format: "xz", names: ["xz"] }]);

for (const mode of ["small-file", "short-file", "large-file", "large-stdin"]) {
  for (const action of ["stdout", "test", "file"]) {
    if (mode === "large-stdin" && action === "file") continue;
    test(`XZ single-stream ${mode} completes ${action} and releases input ownership`, async t => {
      const memory = createMemoryFuseFileSystem();
      t.after(() => memory.destroy());
      const input = Buffer.concat([first, ...Array.from({ length: mode.startsWith("large") ? 3000 : 1 }, () => following)]);
      await writeFuseFile(memory, "/input.xz", input);
      let opens = 0, releases = 0, lookups = 0, forgets = 0;
      const stdout: Uint8Array[] = [];
      const controller = new AbortController();
      const context: CommandContext = {
        command: "xz", args: [], cwd: "/", env: {}, signal: controller.signal,
        stdin: toByteSource(input),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write() { assert.fail("unexpected diagnostic"); } },
        fs: {
          ...memory,
          async lookup(...args) { const entry = await memory.lookup(...args); lookups++; return entry; },
          async publish(...args) { const entry = await memory.publish!(...args); lookups++; return entry; },
          async forget(ino, count) { forgets += count; return memory.forget(ino, count); },
          async open(...args) { const handle = await memory.open(...args); opens++; return handle; },
          async release(...args) { releases++; return memory.release(...args); },
          read(ino, handle, offset, length, options) {
            return memory.read(ino, handle, offset, mode === "short-file" ? Math.min(length, 31) : length, options);
          },
          async destroy() { assert.fail("borrowed filesystem destroyed"); },
        },
      };
      const options = parse("xz", [action === "stdout" ? "-dc" : action === "test" ? "-t" : "-dk",
        "--single-stream", ...(mode === "large-stdin" ? [] : ["/input.xz"])]);
      const [plan] = await planOperands(context, options);
      assert.ok(plan);
      assert.equal(await runOperand(context, plan, options, new DecodedBudget()), false);
      assert.equal(controller.signal.aborted, false);
      assert.equal(opens, mode === "large-stdin" ? 0 : 1);
      assert.equal(releases, opens);
      assert.equal(forgets, lookups);
      assert.equal(Buffer.concat(stdout).toString(), action === "stdout" ? "first\n" : "");
      if (action === "file") assert.equal(Buffer.from(await readFuseFile(memory, "/input")).toString(), "first\n");
      assert.deepEqual(Buffer.from(await readFuseFile(memory, "/input.xz")), input);
    });
  }
}

for (const asyncIO of [true, false]) {
  test(`XZ single-stream closes stdin without pulling past the first member, asyncIO=${asyncIO}`, async () => {
    let closed = false;
    const output: Uint8Array[] = [];
    await transform(signal => (async function* () {
      try {
        yield first;
        assert.fail("reading the following member could block indefinitely");
      } finally { closed = true; signal.throwIfAborted(); }
    })(), async bytes => {
      for await (const chunk of bytes) output.push(chunk.slice());
    }, { ...parse("xz", ["-dc", "--single-stream"]), asyncIO }, new AbortController().signal);
    assert.equal(closed, true);
    assert.equal(Buffer.concat(output).toString(), "first\n");
  });
}

test("XZ single-stream preserves caller cancellation during a file read", async t => {
  const memory = createMemoryFuseFileSystem();
  t.after(() => memory.destroy());
  await writeFuseFile(memory, "/input.xz", Buffer.concat([first, following]));
  const controller = new AbortController();
  const reason = new Error("cancel during read");
  let opens = 0, releases = 0;
  const context: CommandContext = {
    command: "xz", args: [], cwd: "/", env: {}, signal: controller.signal,
    stdin: toByteSource(""),
    stdout: { async write() {} },
    stderr: { async write() {} },
    fs: {
      ...memory,
      async open(...args) { const handle = await memory.open(...args); opens++; return handle; },
      async read(ino, handle, offset, length, options) {
        controller.abort(reason);
        return memory.read(ino, handle, offset, Math.min(length, 31), options);
      },
      async release(...args) {
        releases++;
        return memory.release(...args);
      },
    },
  };
  const options = parse("xz", ["-dk", "--single-stream", "/input.xz"]);
  const [plan] = await planOperands(context, options);
  assert.ok(plan);
  await assert.rejects(runOperand(context, plan, options, new DecodedBudget()), error => error === reason);
  assert.equal(opens, 1);
  assert.equal(releases, opens);
  assert.deepEqual(Buffer.from(await readFuseFile(memory, "/input.xz")), Buffer.concat([first, following]));
});

for (const cancel of [false, true]) {
  test(`XZ single-stream closes its source on ${cancel ? "caller cancellation" : "consumer failure"}`, async () => {
    const controller = new AbortController();
    const reason = new Error("stop consuming");
    let closed = false;
    await assert.rejects(transform(signal => (async function* () {
      try { yield first; }
      finally {
        closed = true;
        assert.equal(signal.reason, reason);
      }
    })(), async output => {
      for await (const chunk of output) {
        assert.ok(chunk.length);
        if (cancel) controller.abort(reason);
        throw reason;
      }
    }, parse("xz", ["-dc", "--single-stream"]), controller.signal), error => error === reason);
    assert.equal(closed, true);
  });
}
