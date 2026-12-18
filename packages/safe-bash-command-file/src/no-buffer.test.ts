import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource, type ByteSource } from "safe-bash-contracts";
import { evalSyncFile } from "./index.js";
import { deferred, proxyFs, run } from "./helpers.js";

for (const flag of ["-n", "--no-buffer"]) {
  test(`${flag} writes each list record before pulling the next chunk`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", Buffer.from("hello\n"));
    await writeFuseFile(fs, "/longer", Buffer.from("{}\n"));
    const output: string[] = [];
    const stdin = (async function* () {
      yield Buffer.from("input\n");
      assert.deepEqual(output, ["input: ASCII text\n"]);
      yield Buffer.from("longer\n");
      assert.deepEqual(output, ["input: ASCII text\n", "longer: JSON text data\n"]);
    })();
    const result = await run([flag, "-f", "-"], {}, { fs, stdin,
      stdout: { async write(bytes) { output.push(Buffer.from(bytes).toString()); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(output.length, 2);
  });

  test(`${flag} accepts ordinary operands with per-record writes`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", Buffer.from("hello\n"));
    const output: string[] = [];
    const args = [flag, "-bi", "input", "input"];
    const result = await run(args, {}, { fs,
      stdout: { async write(bytes) { output.push(Buffer.from(bytes).toString()); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(output, ["text/plain; charset=us-ascii\n", "text/plain; charset=us-ascii\n"]);
    // The synchronous shortcut must defer to the executor that awaits each sink write.
    assert.equal(evalSyncFile(undefined, args, () => Buffer.from("hello\n")), undefined);
  });
}

test("no-buffer awaits backpressure and closes the list on sink failure or cancellation", async () => {
  for (const cancel of [false, true]) {
    const started = deferred(), resume = deferred(), controller = new AbortController();
    const reason = new FsError("EPIPE", { message: "stop output" });
    let pulls = 0, closed = false;
    const stdin = (async function* () {
      try {
        pulls++;
        yield Buffer.from("missing\n");
        pulls++;
        yield Buffer.from("later\n");
      } finally { closed = true; }
    })();
    const running = run(["-n", "-f", "-"], {}, { stdin, signal: controller.signal,
      stdout: { async write() { started.resolve(); await resume.promise; if (!cancel) throw reason; } },
    });
    const checked = assert.rejects(running, error => error === reason);
    try {
      await Promise.race([started.promise, running]);
      assert.equal(pulls, 1);
      if (cancel) controller.abort(reason);
      else resume.resolve();
      await checked;
      assert.equal(pulls, 1);
      assert.equal(closed, true);
    } finally { resume.resolve(); await checked; }
  }
});

test("no-buffer cancellation closes a pending next list read", async () => {
  const started = deferred(), controller = new AbortController();
  const reason = new Error("cancel list");
  let pulls = 0, closed = false;
  const output: string[] = [];
  const stdin: ByteSource = { [Symbol.asyncIterator]() { return {
    async next() {
      if (++pulls === 1) return { done: false, value: Buffer.from("missing\n") };
      assert.equal(output.length, 1);
      started.resolve();
      return new Promise<IteratorResult<Uint8Array>>(() => {});
    },
    async return() { closed = true; return { done: true, value: undefined }; },
  }; } };
  const running = run(["-n", "-f", "-"], {}, { stdin, signal: controller.signal,
    stdout: { async write(bytes) { output.push(Buffer.from(bytes).toString()); } },
  });
  const checked = assert.rejects(running, error => error === reason);
  await Promise.race([started.promise, running]);
  controller.abort(reason);
  await checked;
  assert.equal(closed, true);
});

test("no-buffer decodes split UTF-8, multiple lines and an unterminated last name", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const name of ["é", "input", "last"]) await writeFuseFile(fs, `/${name}`, Buffer.from("hello\n"));
  const stdin = (async function* () {
    yield Buffer.from([0xc3]);
    yield Buffer.from([0xa9, 10]);
    yield Buffer.from("input\nlast");
  })();
  const result = await run(["-nf", "-"], {}, { fs, stdin });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "é: ASCII text\ninput: ASCII text\nlast: ASCII text\n");
});

test("no-buffer marks stdin used before inspecting a listed stdin operand", async () => {
  const result = await run(["-nb", "-f", "-", "-f", "-", "-"], {}, { stdin: toByteSource("-\n") });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "empty\nempty\n");
});

test("no-buffer releases a filesystem list handle when output fails", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/names", Buffer.from("missing\nlater\n"));
  let opened = 0, released = 0;
  const fs = proxyFs(memory, {
    async openSnapshot(...args: Parameters<NonNullable<typeof memory.openSnapshot>>) {
      opened++;
      return memory.openSnapshot!(...args);
    },
    async release(...args: Parameters<typeof memory.release>) { released++; return memory.release(...args); },
  });
  const reason = new Error("sink failed");
  await assert.rejects(run(["-n", "-f", "names"], {}, { fs,
    stdout: { async write() { throw reason; } },
  }), error => error === reason);
  assert.equal(opened, 1);
  assert.equal(released, opened);
});

for (const [limits, diagnostic] of [
  [{ maxEntries: 1 }, "entry"],
  [{ maxArgumentBytes: 15 }, "argument"],
  [{ maxInputBytes: 12 }, "input"],
] as const) {
  test(`no-buffer retains the shared ${diagnostic} limit after a completed record`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", Buffer.from("hello\n"));
    let closed = false;
    const stdin = (async function* () {
      try { yield Buffer.from("input\n"); yield Buffer.from("input\n"); }
      finally { closed = true; }
    })();
    const result = await run(["-n", "-f", "-"], { limits }, { fs, stdin });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "input: ASCII text\n");
    assert.ok(result.stderr.startsWith(`file: ${diagnostic} limit exceeded`));
    assert.equal(closed, true);
  });
}
