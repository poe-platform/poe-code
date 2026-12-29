import assert from "node:assert/strict";
import test from "node:test";
import { SortWork } from "safe-bash-command-sort/work";
import { textCommands } from "../../src/commands/text.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell, ShellLimitError } from "../../src/shell/index.js";
import { chunks, fixture, run } from "./helpers.js";

for (const args of [["-d,", "-f1"], ["--delimiter=,", "--fields=1"]]) {
  for (const length of [8192, 65536]) for (const ending of ["", "\n"]) {
    test(`cut retains only a finite field prefix: ${args[0]}, ${length}, ${JSON.stringify(ending)}`, async t => {
      const fs = await fixture();
      t.after(() => fs.destroy());
      const bytes = Buffer.from("K," + "x".repeat(length) + ending);
      const set = Uint8Array.prototype.set;
      let copied = 0;
      t.mock.method(Uint8Array.prototype, "set", function (this: Uint8Array, source: ArrayLike<number>, offset?: number) {
        copied += source.length;
        return set.call(this, source, offset);
      });
      const result = await run("cut", args, { fs, commands: textCommands(), stdin: chunks(bytes, 1024) });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "K\n");
      assert.equal(result.stderr, "");
      assert.ok(copied < 4096, `${copied} copied bytes for a two-byte retained field prefix`);
    });
  }

  for (const field of [4096, 4097, 8193]) {
    test(`cut bounds pre-checkpoint field searches: ${args[0]}, ${field}`, async t => {
      const fs = await fixture();
      t.after(() => fs.destroy());
      const controller = new AbortController();
      const reason = new Error("stop dense field prefix");
      const dense = new TextEncoder().encode("a,".repeat(8192));
      const indexOf = Uint8Array.prototype.indexOf;
      let searches = 0, beforeAbort = -1, closed = false;
      t.mock.method(Uint8Array.prototype, "indexOf", function (this: Uint8Array, byte: number, from?: number) {
        if (byte === 44) searches++;
        return indexOf.call(this, byte, from);
      });
      const stdin = { async *[Symbol.asyncIterator]() {
        try { yield dense; beforeAbort = searches; controller.abort(reason); yield Uint8Array.of(10); }
        finally { closed = true; }
      } };
      const selected = args[0]!.startsWith("--") ? [args[0]!, `--fields=${field}`] : [args[0]!, `-f${field}`];
      await assert.rejects(run("cut", selected, { fs, commands: textCommands(), stdin, signal: controller.signal }), error => error === reason);
      assert.equal(closed, true);
      assert.ok(beforeAbort <= 4097, `${beforeAbort} uncharged delimiter searches`);
      if (field > 4096) assert.equal(beforeAbort, 0);
    });
  }

  for (const field of [4096, 4097]) {
    test(`cut preserves the field-retention boundary: ${args[0]}, ${field}`, async t => {
      const fs = await fixture();
      t.after(() => fs.destroy());
      const selected = args[0]!.startsWith("--") ? [args[0]!, `--fields=${field}`] : [args[0]!, `-f${field}`];
      const stdin = { async *[Symbol.asyncIterator]() {
        yield Buffer.from("a,".repeat(field - 1) + "Z,");
        yield Buffer.from("discard\n");
      } };
      const result = await run("cut", selected, { fs, commands: textCommands(), stdin });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "Z\n");
    });
  }
}

test("cut fast path snapshots completing chunks before output waits", async t => {
  const fs = await fixture();
  t.after(() => fs.destroy());
  const completed = Buffer.from("\nB,y\n");
  const output: Uint8Array[] = [];
  const result = await textCommands().find(command => command.name === "cut")!.execute({
    command: "cut", args: ["-d,", "-f1"], fs, cwd: "/work", env: {}, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {
      yield Buffer.from("A".repeat(65536) + ",");
      yield Buffer.alloc(8192, 120);
      yield completed;
    } },
    stdout: { async write(bytes) { output.push(bytes.slice()); completed.fill(0); } },
    stderr: { async write(bytes) { assert.fail(Buffer.from(bytes).toString()); } },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(Buffer.concat(output).toString(), "A".repeat(65536) + "\nB\n");
});

for (const pieces of [[Buffer.from("raw"), Buffer.from("data")], [Buffer.alloc(65536, 120)]]) {
  test(`cut preserves sync field-mask fallback for ${pieces[0]!.length}-byte fragments`, async t => {
    const fs = await fixture();
    t.after(() => fs.destroy());
    const signal = new AbortController().signal;
    let reads = 0;
    const iterator = {
      tryNextSync(): IteratorResult<Uint8Array> { return reads < pieces.length ? { done: false, value: pieces[reads++]! } : (reads++, { done: true, value: undefined }); },
      async next() { return this.tryNextSync(); },
    };
    const stdin = { abortSignal: signal, tryReadAllSync() { assert.fail("capability must not be called"); }, [Symbol.asyncIterator]() { return iterator; } };
    const result = await run("cut", ["-d,", "-f1,2"], { fs, commands: textCommands(), stdin, signal });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, Buffer.concat(pieces).toString() + "\n");
    assert.equal(reads, pieces.length + 1);
  });
}

for (const length of [0, 4095, 4096, 4097, 12288]) {
  test(`cut preserves discarded field lookahead charges for ${length} bytes`, async t => {
    const fs = await fixture();
    t.after(() => fs.destroy());
    const charges: number[] = [];
    const charge = SortWork.prototype.charge;
    t.mock.method(SortWork.prototype, "charge", function (this: SortWork, units = 1) { charges.push(units); return charge.call(this, units); });
    const stdin = { async *[Symbol.asyncIterator]() { yield Buffer.from("K,"); yield Buffer.alloc(length, 120); yield Uint8Array.of(10); } };
    const result = await run("cut", ["--delimiter=,", "--fields=1"], { fs, commands: textCommands(), stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "K\n");
    const lookahead = length ? Array.from({ length: Math.ceil(length / 4096) }, (_, index) => Math.min(4096, length - index * 4096)) : [0];
    assert.deepEqual(charges, [1, 1, 1, 2, 1, 1, ...lookahead, 1, 1]);
  });
}

for (const reason of [false, null]) {
  test(`cut retains a falsy abort reason during discarded lookahead: ${reason}`, async t => {
    const fs = await fixture();
    t.after(() => fs.destroy());
    const controller = new AbortController();
    const charge = SortWork.prototype.charge;
    let charged = 0, closed = false;
    t.mock.method(SortWork.prototype, "charge", function (this: SortWork, units = 1) {
      charged += units;
      if (charged >= 5000) controller.abort(reason);
      return charge.call(this, units);
    });
    const stdin = { async *[Symbol.asyncIterator]() {
      try { yield Buffer.from("K,"); yield Buffer.alloc(12288, 120); yield Uint8Array.of(10); }
      finally { closed = true; }
    } };
    await assert.rejects(run("cut", ["--delimiter=,", "--fields=1"], { fs, commands: textCommands(), stdin, signal: controller.signal }), error => error === reason);
    assert.equal(closed, true);
  });
}

for (const command of ["cut -d, -f1", "cut --delimiter=, --fields=1"]) {
  test(`cut retains named-file admission for discarded fields: ${command}`, async t => {
    const shell = new Shell({ fs: await fixture({ input: "K,xxxx\n" }), commands: new CommandRegistry(textCommands()) });
    t.after(() => shell.dispose());
    await assert.rejects(shell.exec(command + " /work/input", { limits: { maxInputBytes: 3 } }),
      error => error instanceof ShellLimitError && error.limit === "maxInputBytes");
    const result = await shell.exec(command, { stdin: chunks("K,xxxx\n", 2), limits: { maxInputBytes: 3 } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "K\n");
  });
}
