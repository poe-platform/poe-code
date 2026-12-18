import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { collectBytes, FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

async function run(args: string[], input: string, options: Partial<CommandContext> = {}) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/a", new Uint8Array());
  await writeFuseFile(fs, "/roots", Buffer.from("/work/a\0"));
  let stdout = "", stderr = "", reads = 0, closed = false;
  const calls: unknown[] = [];
  try {
    const result = await createFindCommand().execute({
      command: "find", args, cwd: "/", env: { LC_ALL: "C" }, fs,
      signal: new AbortController().signal,
      stdin: (async function* () {
        try { for (const byte of Buffer.from(input)) { reads++; yield Uint8Array.of(byte); } }
        finally { closed = true; }
      })(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      async invoke(command, args, child) {
        calls.push([command, [...args], child!.cwd, await collectBytes(child!.stdin!, {})]);
        return { exitCode: 0 };
      },
      ...options,
    });
    return { ...result, stdout, stderr, calls, reads, closed };
  } finally { await fs.destroy(); }
}

// GNU findutils 4.9.0, Querying: C-locale affirmative responses start with y/Y;
// rejection is false, and accepted commands receive /dev/null as standard input.
for (const action of ["-ok", "-okdir"]) {
  for (const response of ["y\n", "Yes\n", "n\n", "\n", "", "y", " y\n"]) {
    test(`find ${action} response ${JSON.stringify(response)}`, async () => {
      const result = await run(["/work/a", action, "record", "{}", ";", "-o", "-print"], response + (response.endsWith("\n") ? "unrelated" : ""));
      const accepted = response.startsWith("y") || response.startsWith("Y");
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, accepted ? "" : "/work/a\n");
      assert.equal(result.stderr, "< record ... /work/a > ? ");
      assert.deepEqual(result.calls, accepted ? [["record", [action === "-okdir" ? "./a" : "/work/a"], action === "-okdir" ? "/work" : "/", new Uint8Array()]] : []);
      assert.equal(result.reads, response.length);
      assert.equal(result.closed, true);
    });
  }
}

test("find shares responses across confirmation actions without losing chunk remainders", async () => {
  const result = await run(["/work/a", "-ok", "record", "first:{}", ";", ",", "-okdir", "record", "second:{}", ";"], "", { stdin: toByteSource("n\ny\n") });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.calls, [["record", ["second:./a"], "/work", new Uint8Array()]]);
  assert.equal(result.stdout, "");
});

test("find confirmation honors short circuiting and child failure", async () => {
  const skipped = await run(["/work/a", "-false", "-ok", "record", "{}", ";"], "y\n");
  assert.equal(skipped.reads, 0);
  assert.equal(skipped.stderr, "");
  const failed = await run(["/work/a", "-ok", "record", "{}", ";", "-o", "-print"], "y\n", { async invoke() { return { exitCode: 7 }; } });
  assert.equal(failed.exitCode, 0);
  assert.equal(failed.stdout, "/work/a\n");
});

for (const action of ["-ok", "-okdir"]) {
  for (const args of [
    ["-files0-from", "-", action, "record", "{}", ";"],
    [action, "record", "{}", ";", "-files0-from", "-"],
    ["/work/a", action, "record", "{}", "+"],
  ]) test(`find rejects incompatible confirmation syntax: ${args.join(" ")}`, async () => {
    const result = await run(args, "y\n");
    assert.equal(result.exitCode, 2);
    assert.equal(result.reads, 0);
    assert.deepEqual(result.calls, []);
    assert.match(result.stderr, /cannot combine|terminated/);
  });
}

test("find can confirm roots read from a virtual file", async () => {
  const result = await run(["-files0-from", "/roots", "-ok", "record", "{}", ";"], "y\n");
  assert.equal(result.exitCode, 0);
  assert.equal(result.calls.length, 1);
});

test("find cancels an outstanding confirmation read and releases its reader and memory", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel confirmation");
  let closed = 0, held = 0;
  const stdin = {
    [Symbol.asyncIterator]() { return this; },
    next(): Promise<IteratorResult<Uint8Array>> {
      queueMicrotask(() => controller.abort(reason));
      return new Promise(() => {});
    },
    async return(): Promise<IteratorResult<Uint8Array>> { closed++; return { done: true, value: undefined }; },
  };
  await assert.rejects(run(["/work/a", "-ok", "record", "{}", ";"], "", {
    stdin, signal: controller.signal,
    memoryBudget: { reserve(bytes) { held += bytes; return () => { held -= bytes; }; } },
  }), error => error === reason);
  assert.equal(closed, 1);
  assert.equal(held, 0);
});

for (const failure of ["input", "memory", "work", "stderr"] as const) test(`find releases confirmation input on ${failure} failure`, async () => {
  let held = 0, started = false, closed = false, reads = 0;
  const reason = new Error(failure);
  const options: Partial<CommandContext> = {
    stdin: (async function* () {
      started = true;
      try { for (const byte of Buffer.from("yes\nunrelated")) { reads++; yield Uint8Array.of(byte); } }
      finally { closed = true; }
    })(),
    inputBudget: { maxBytes: failure === "input" ? 1 : Infinity, check() {} },
    memoryBudget: { reserve(bytes) {
      if (started && failure === "memory") throw reason;
      held += bytes; return () => { held -= bytes; };
    } },
    checkBudget() { if (started && failure === "work") throw reason; },
    ...(failure === "stderr" ? { stderr: { async write() { throw new FsError("EPIPE"); } } } : {}),
  };
  if (failure === "memory" || failure === "work") await assert.rejects(run(["/work/a", "-ok", "record", "{}", ";"], "", options), error => error === reason);
  else {
    const result = await run(["/work/a", "-ok", "record", "{}", ";"], "", options);
    assert.notEqual(result.exitCode, 0);
    assert.deepEqual(result.calls, []);
  }
  assert.equal(held, 0);
  assert.equal(closed, failure !== "stderr");
  assert.ok(reads <= 2);
});


test("find bounds response memory independently of line length and charges input across actions", async () => {
  let held = 0, peak = 0;
  const result = await run(["/work/a", "-ok", "record", "{}", ";", ",", "-ok", "record", "{}", ";"], "", {
    stdin: (async function* () { yield Buffer.from("y"); for (let i = 0; i < 128; i++) yield Buffer.alloc(128, 120); yield Buffer.from("\ny\n"); })(),
    memoryBudget: { reserve(bytes) { held += bytes; peak = Math.max(peak, held); return () => { held -= bytes; }; } },
    inputBudget: { maxBytes: 16387, check(total) { assert.ok(total <= 16388); } },
  });
  // The chunk containing both answers exceeds the shared limit, before either runs.
  assert.equal(result.exitCode, 1);
  assert.equal(result.calls.length, 0);
  assert.equal(held, 0);
  assert.ok(peak < 25000, `retained ${peak} bytes`);
});

test("find leaves exec child stdin unchanged", async () => {
  const result = await run(["/work/a", "-exec", "record", "{}", ";"], "payload");
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.calls, [["record", ["/work/a"], "/", new TextEncoder().encode("payload")]]);
  assert.equal(result.stderr, "");
});
