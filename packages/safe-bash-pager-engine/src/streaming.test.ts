import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createBytePipe, FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createPagerCommand } from "./index.js";

async function fixture(t: TestContext, input: Uint8Array) {
  const memory = createMemoryFuseFileSystem();
  t.after(() => memory.destroy());
  await writeFuseFile(memory, "/input", input);
  const counts = { bytes: 0, reads: 0, releases: 0 };
  const fs = {
    ...memory,
    async read(...args: Parameters<typeof memory.read>) {
      const bytes = await memory.read(...args);
      counts.bytes += bytes.length;
      counts.reads++;
      return bytes;
    },
    async release(...args: Parameters<typeof memory.release>) {
      counts.releases++;
      return memory.release(...args);
    },
  };
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const controller = new AbortController();
  const context: CommandContext = {
    command: "less", args: ["/input"], cwd: "/", env: {}, fs,
    signal: controller.signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  };
  return { memory, fs, context, controller, counts, stdout, stderr };
}

for (const name of ["less", "more"] as const) {
  for (const size of [1024 * 1024, 8 * 1024 * 1024]) {
    test(`${name} closes a large file when the downstream pipe stops (${size} bytes)`, async t => {
      const input = new Uint8Array(size).fill(65);
      input.set(Buffer.from("first line\n"));
      const f = await fixture(t, input);
      const pipe = createBytePipe({ highWaterMark: 65536 });
      t.after(() => pipe.abort());
      const reader = pipe.readable[Symbol.asyncIterator]();
      const execution = assert.rejects(async () => createPagerCommand(name).execute({
        ...f.context, command: name, stdout: pipe.writable,
      }), { code: "EPIPE" });
      if (name === "more") assert.equal(Buffer.from((await reader.next()).value!).toString(), "::::::::::::::\n/input\n::::::::::::::\n");
      const first = await reader.next();
      assert.equal(Buffer.from(first.value!).subarray(0, 11).toString(), "first line\n");
      await reader.return!();
      await execution;
      assert.ok(f.counts.bytes <= 3 * 65536, `read ${f.counts.bytes} of ${size} bytes`);
      assert.equal(f.counts.releases, 1);
      assert.equal(Buffer.concat(f.stderr).toString(), "");
      assert.deepEqual(await readFuseFile(f.memory, "/input"), input);
    });
  }
}

test("pass-through concatenates binary file and stdin operands exactly in bounded chunks", async t => {
  const input = Uint8Array.from({ length: 150000 }, (_, i) => i % 256);
  const f = await fixture(t, input);
  await writeFuseFile(f.memory, "/second", Uint8Array.of(255, 0, 254));
  const result = await createPagerCommand("less").execute({
    ...f.context, args: ["/input", "-", "/second"], stdin: toByteSource(Uint8Array.of(128, 0)),
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(Buffer.concat(f.stdout), Buffer.concat([input, Uint8Array.of(128, 0, 255, 0, 254)]));
  assert.ok(f.stdout.every(bytes => bytes.length <= 65536));
  assert.equal(f.counts.releases, 2);
});

for (const budget of ["command", "context"] as const) {
  test(`streaming enforces cumulative ${budget} input admission before output`, async t => {
    const f = await fixture(t, new Uint8Array(65536 * 4).fill(65));
    const totals: number[] = [];
    const failure = new Error("input budget exceeded");
    const context: CommandContext = {
      ...f.context, args: ["-", "/input"], stdin: toByteSource("a"),
      inputBudget: { maxBytes: budget === "context" ? 65537 : Infinity, check(total) {
        totals.push(total);
        if (budget === "context" && total > 65537) throw failure;
      } },
    };
    const execution = async () => createPagerCommand("less", budget === "command" ? { maxInputBytes: 65537 } : {}).execute(context);
    if (budget === "context") await assert.rejects(execution, error => error === failure);
    else {
      assert.equal((await execution()).exitCode, 1);
      assert.match(Buffer.concat(f.stderr).toString(), /input exceeds maximum size of 65537 bytes/u);
    }
    assert.deepEqual(totals, [1, 65537, 65538]);
    assert.equal(Buffer.concat(f.stdout).length, 65537);
    assert.equal(f.counts.releases, 1);
    assert.equal(f.counts.bytes, 65537);
  });
}

test("a late file-read fault preserves prior output, reports the file and continues", async t => {
  const f = await fixture(t, new Uint8Array(65536 * 4).fill(65));
  await writeFuseFile(f.memory, "/next", Buffer.from("next\n"));
  const read = f.fs.read;
  f.fs.read = async (...args) => {
    if (args[2] === 65536n) throw new FsError("EIO", { message: "late read failure" });
    return read(...args);
  };
  const result = await createPagerCommand("less").execute({ ...f.context, args: ["/input", "/next"] });
  assert.equal(result.exitCode, 1);
  assert.equal(Buffer.concat(f.stdout).length, 65536 + 5);
  assert.equal(Buffer.concat(f.stdout).subarray(-5).toString(), "next\n");
  assert.equal(Buffer.concat(f.stderr).toString(), "less: /input: EIO: late read failure\n");
  assert.equal(f.counts.releases, 2);
});

for (const during of ["read", "write"] as const) {
  test(`cancellation during ${during} releases the input and propagates its reason`, async t => {
    const f = await fixture(t, new Uint8Array(65536 * 4).fill(65));
    const reason = new Error("cancelled");
    if (during === "read") {
      const read = f.fs.read;
      f.fs.read = async (...args) => {
        if (args[2] === 65536n) {
          f.controller.abort(reason);
          assert.equal(args[4]?.signal?.reason, reason);
          throw reason;
        }
        return read(...args);
      };
    } else {
      f.context.stdout.write = async bytes => {
        f.stdout.push(bytes.slice());
        f.controller.abort(reason);
      };
    }
    await assert.rejects(async () => createPagerCommand("less").execute(f.context), error => error === reason);
    assert.equal(f.counts.bytes, 65536);
    assert.equal(f.counts.releases, 1);
    assert.equal(Buffer.concat(f.stderr).length, 0);
  });
}

test("stream chunks remain owned when the filesystem reuses its read buffer", async t => {
  const f = await fixture(t, new Uint8Array(65536 * 2));
  const shared = new Uint8Array(65536);
  f.fs.read = async (_ino, _fh, offset, size) => {
    if (offset >= 131072n) { shared.fill(0); return new Uint8Array(); }
    shared.fill(offset === 0n ? 65 : 66);
    return shared.subarray(0, Math.min(size, shared.length));
  };
  const chunks: Uint8Array[] = [];
  assert.equal((await createPagerCommand("less").execute({
    ...f.context, stdout: { async write(bytes) { chunks.push(bytes); } },
  })).exitCode, 0);
  assert.equal(chunks.length, 2);
  assert.ok(chunks[0]!.every(byte => byte === 65));
  assert.ok(chunks[1]!.every(byte => byte === 66));
  assert.equal(f.counts.releases, 1);
});

for (const name of ["less", "more"] as const) {
  test(`${name} cancels while scanning a long formatted line`, async t => {
    const f = await fixture(t, new Uint8Array(1024 * 1024).fill(65));
    const reason = new Error("cancelled during line scan");
    const result = createPagerCommand(name).execute({
      ...f.context, command: name, args: ["-s", "-"],
      stdin: (async function* () {
        yield new Uint8Array(1024 * 1024).fill(65);
        setTimeout(() => f.controller.abort(reason), 0);
      })(),
    });
    await assert.rejects(async () => result, error => error === reason);
    assert.equal(f.stdout.length, 0);
    assert.equal(f.stderr.length, 0);
  });

  test(`${name} resets squeezed blank runs across formatted files`, async t => {
    const f = await fixture(t, Buffer.from("one\n\n\n"));
    await writeFuseFile(f.memory, "/second", Buffer.from("\n\ntwo"));
    const result = await createPagerCommand(name).execute({
      ...f.context, command: name, args: ["-s", "/input", "/second"],
    });
    const banner = (file: string) => name === "more" ? `::::::::::::::\n${file}\n::::::::::::::\n` : "";
    assert.equal(result.exitCode, 0);
    assert.equal(Buffer.concat(f.stdout).toString(), `${banner("/input")}one\n\n${banner("/second")}\ntwo`);
  });
}

// Output cancellation must propagate its original reason, including while the
// sink is blocked. Formatting must obey the same contract as raw streaming.
for (const { name, args, input, write, output } of [
  { name: "less", args: ["-N", "/input"], input: "one\n", write: 1, output: "     1  " },
  { name: "less", args: ["-N", "/input"], input: "one\n", write: 2, output: "     1  one\n" },
  { name: "less", args: ["/input"], input: "one\n", write: 1, output: "one\n" },
  { name: "more", args: ["-s", "/input", "/input"], input: "one\n", write: 1, output: "::::::::::::::\n/input\n::::::::::::::\n" },
  { name: "more", args: ["/input", "/input"], input: "", write: 1, output: "::::::::::::::\n/input\n::::::::::::::\n" },
] as const) {
  for (const blocked of [false, true]) {
    test(`${name} ${args.join(" ")} propagates cancellation at write ${write} (blocked: ${blocked})`, async t => {
      const f = await fixture(t, Buffer.from(input));
      const reason = new Error("cancelled during output");
      let release!: () => void;
      const pending = new Promise<void>(resolve => { release = resolve; });
      t.after(release);
      let entered!: () => void;
      const writing = new Promise<void>(resolve => { entered = resolve; });
      const execution = createPagerCommand(name).execute({
        ...f.context, command: name, args: [...args],
        stdout: { write(bytes) {
          f.stdout.push(bytes.slice());
          if (f.stdout.length !== write) return Promise.resolve();
          entered();
          if (blocked) {
            queueMicrotask(() => f.controller.abort(reason));
            return pending;
          }
          f.controller.abort(reason);
          return Promise.resolve();
        } },
      });
      const result = Promise.resolve(execution).then(value => value, error => error);
      await writing;
      assert.equal(await Promise.race([result, setImmediate("still waiting for the sink")]), reason);
      assert.equal(Buffer.concat(f.stdout).toString(), output);
      assert.equal(f.stderr.length, 0);
      assert.equal(f.counts.releases, 1);
      assert.deepEqual(await readFuseFile(f.memory, "/input"), new TextEncoder().encode(input));
    });
  }
}
