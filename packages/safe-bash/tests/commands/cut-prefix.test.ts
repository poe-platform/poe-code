import assert from "node:assert/strict";
import test from "node:test";
import { textCommands } from "../../src/commands/text.js";
import { CommandRegistry, FsError } from "../../src/contracts/index.js";
import { registerYieldCheckpoint } from "../../src/contracts/yield.js";
import { Shell, ShellLimitError } from "../../src/shell/index.js";
import { chunks, fixture, run } from "./helpers.js";

for (const delimiter of [10, 0]) for (const terminated of [false, true]) {
  test(`cut bounds retained finite byte prefixes (${delimiter}, terminated=${terminated})`, async t => {
    const bytes = Buffer.alloc(128 * 1024, 120);
    if (terminated) bytes[bytes.length - 1] = delimiter;
    const fs = await fixture();
    t.after(() => fs.destroy());
    const set = Uint8Array.prototype.set;
    let copied = 0;
    t.mock.method(Uint8Array.prototype, "set", function (this: Uint8Array, source: ArrayLike<number>, offset?: number) {
      copied += source.length;
      return set.call(this, source, offset);
    });
    const result = await run("cut", ["-b4-8,20-32", ...(delimiter === 0 ? ["-z"] : []), "--out=|"], {
      fs, commands: textCommands(), stdin: chunks(bytes, 1024),
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "xxxxx|" + "x".repeat(13) + String.fromCharCode(delimiter));
    assert.ok(copied < 4096, `${copied} copied bytes for a 32-byte retained prefix`);
  });
}

for (const delimiter of [10, 0]) {
  test(`cut owns reused byte prefixes and flushes complete records (${delimiter})`, async t => {
    const fs = await fixture();
    t.after(() => fs.destroy());
    const stdout: Uint8Array[] = [];
    const command = textCommands().find(command => command.name === "cut")!;
    const block = Buffer.alloc(4096, 120);
    block.write("ABC");
    const result = await command.execute({
      command: "cut", args: ["-b1,3", "--out=|", ...(delimiter === 0 ? ["-z"] : [])],
      fs, cwd: "/work", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {
        yield block;
        assert.equal(stdout.length, 0, "an unfinished record must not emit its prefix");
        block.fill(121);
        yield block;
        block.fill(0);
        yield new Uint8Array();
        yield Uint8Array.of(delimiter, delimiter, 68, 69, 70, delimiter, 71);
        assert.equal(Buffer.concat(stdout).toString(), `A|C${String.fromCharCode(delimiter)}${String.fromCharCode(delimiter)}D|F${String.fromCharCode(delimiter)}`);
        yield Uint8Array.of(72, 73);
      } },
      stdout: { async write(bytes) { stdout.push(bytes); } },
      stderr: { async write(bytes) { assert.fail(Buffer.from(bytes).toString()); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(Buffer.concat(stdout).toString(), `A|C${String.fromCharCode(delimiter)}${String.fromCharCode(delimiter)}D|F${String.fromCharCode(delimiter)}G|I${String.fromCharCode(delimiter)}`);
  });
}

for (const failure of ["EIO", "EFBIG", "abort"] as const) {
  test(`cut still reads a discarded suffix through ${failure}`, async t => {
    const fs = await fixture();
    t.after(() => fs.destroy());
    const controller = new AbortController();
    const reason = new Error("cancel discarded cut suffix");
    let closed = false;
    const stdin = { async *[Symbol.asyncIterator]() {
      try {
        yield Buffer.from("ok\npartial");
        yield Buffer.alloc(8192, 120);
        if (failure === "abort") controller.abort(reason);
        else throw new FsError(failure);
        yield Buffer.from("tail\n");
      } finally { closed = true; }
    } };
    const pending = run("cut", ["-b1-2"], { fs, commands: textCommands(), stdin, signal: controller.signal });
    if (failure === "abort") await assert.rejects(pending, error => error === reason);
    else {
      const result = await pending;
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "ok\n");
      assert.ok(result.stderr.includes(failure));
    }
    assert.equal(closed, true);
  });
}

for (const abort of [false, true]) {
  test(`cut charges discarded record bytes after completion (abort=${abort})`, async t => {
    const fs = await fixture();
    t.after(() => fs.destroy());
    const controller = new AbortController();
    const reason = new FsError("EFBIG");
    let complete = false;
    let checkpoints = 0;
    registerYieldCheckpoint(controller.signal, () => {
      if (++checkpoints === 3) {
        assert.equal(complete, true);
        if (abort) controller.abort(reason);
        else throw reason;
      }
    });
    const stdin = { async *[Symbol.asyncIterator]() {
      yield Buffer.alloc(4096, 120);
      yield Buffer.alloc(4096, 121);
      complete = true;
      yield Uint8Array.of(10);
    } };
    const pending = run("cut", ["-b1"], { fs, commands: textCommands(), stdin, signal: controller.signal });
    if (abort) await assert.rejects(pending, error => error === reason);
    else {
      const result = await pending;
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "x");
      assert.ok(result.stderr.includes("EFBIG"));
    }
    assert.equal(checkpoints, 3);
  });
}

for (const [args, expected] of [
  [["-b1,2,4096-4097,9000", "--out=|"], "a|b|no|d\n"],
  [["-b9000,2-4,1-3,4096-4097", "--out=|"], "abcd|no|d\n"],
  [["-b" + Array.from({ length: 20 }, (_, index) => 1 + index * 500).join(","), "--out=|"], "a|g|m|s|y|e|k|q|w|c|i|o|u|a|g|m|s|y|e|k\n"],
  [["-b1-2,4-9999", "--complement", "--out=|"], "c|p\n"],
  [["-b9998-"], "nop\n"],
  [["-b20000"], "\n"],
] as const) {
  test(`cut preserves sparse, adjacent and unbounded ranges: ${args.join(" ")}`, async t => {
    const fs = await fixture();
    t.after(() => fs.destroy());
    const result = await run("cut", args, { fs, commands: textCommands(), stdin: chunks(Uint8Array.from({ length: 10000 }, (_, index) => 97 + index % 26), 101) });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  });
}

test("cut retains per-file byte positions and final record boundaries", async t => {
  const fs = await fixture({ first: "a".repeat(10000), second: "BCD\n\nEF" });
  t.after(() => fs.destroy());
  const result = await run("cut", ["-b1,3", "--out=|", "first", "second"], { fs, commands: textCommands() });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "a|a\nB|D\n\nE\n");
});

for (const limit of ["maxOutputBytes", "maxPipelineBytes"] as const) {
  test(`cut finite prefix preserves shell ${limit} failures`, async t => {
    const shell = new Shell({ fs: await fixture(), commands: new CommandRegistry(textCommands()) });
    t.after(() => shell.dispose());
    let closed = false;
    const stdin = { async *[Symbol.asyncIterator]() {
      try {
        yield Buffer.alloc(4096, 120);
        yield Buffer.alloc(4096, 121);
        yield Uint8Array.of(10);
      } finally { closed = true; }
    } };
    const source = limit === "maxPipelineBytes" ? "cut -b1 | cut -b1" : "cut -b1";
    await assert.rejects(shell.exec(source, { stdin, limits: { [limit]: 1 } }),
      error => error instanceof ShellLimitError && error.limit === limit);
    assert.equal(closed, true);
  });
}


test("cut finite prefix preserves the shell file input ceiling", async t => {
  const fs = await fixture({ input: Buffer.alloc(8192, 120) });
  const shell = new Shell({ fs, commands: new CommandRegistry(textCommands()) });
  t.after(() => shell.dispose());
  await assert.rejects(shell.exec("cut -b1 /work/input", { limits: { maxInputBytes: 5000 } }),
    error => error instanceof ShellLimitError && error.limit === "maxInputBytes");
});
