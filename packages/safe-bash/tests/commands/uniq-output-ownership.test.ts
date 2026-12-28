import assert from "node:assert/strict";
import test from "node:test";
import { textCommands } from "../../src/commands/text.js";
import { type ByteSource } from "../../src/contracts/index.js";
import { Shell, ShellLimitError, standardCommands } from "../../src/index.js";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { chunks, fixture, run } from "./helpers.js";

for (const args of [[], ["-D"], ["--group"]]) for (const terminated of [false, true]) {
  test(`uniq ${args.join(" ")} publishes private long records without copying the whole output queue (terminated=${terminated})`, async t => {
    const fs = await fixture();
    t.after(() => fs.destroy());
    const block = new Uint8Array(65536).fill(120);
    const newline = Uint8Array.of(10);
    const set = Uint8Array.prototype.set;
    let copied = 0;
    let beforeFirstWrite: number | undefined;
    t.mock.method(Uint8Array.prototype, "set", function (this: Uint8Array, source: ArrayLike<number>, offset?: number) {
      if (this.byteLength === 65536) copied += source.length;
      return set.call(this, source, offset);
    });
    const stdout: Uint8Array[] = [];
    const command = textCommands().find(command => command.name === "uniq")!;
    const result = await command.execute({
      command: "uniq", args, cwd: "/work", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {
        for (let line = 0; line < 2; line++) {
          for (let part = 0; part < 4; part++) yield block;
          if (line === 0 || terminated) yield newline;
        }
      } },
      stdout: { async write(bytes) { beforeFirstWrite ??= copied; stdout.push(bytes); } },
      stderr: { async write(bytes) { assert.fail(Buffer.from(bytes).toString()); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(Buffer.concat(stdout).toString(), ("x".repeat(4 * block.length) + "\n").repeat(args.length ? 2 : 1));
    assert.ok(beforeFirstWrite !== undefined && beforeFirstWrite <= 2 * block.length,
      `${beforeFirstWrite} output bytes copied before the first write`);
  });
}

test("uniq private output ranges preserve count prefixes, NUL group separators and delayed duplicates", async t => {
  const fs = await fixture();
  t.after(() => fs.destroy());
  const line = "x".repeat(131079);
  for (const [args, input, expected] of [
    [["-c"], `${line}\n${line}`, `      2 ${line}\n`],
    [["-z", "--group=both"], `${line}\0${line}`, `\0${line}\0${line}\0\0`],
    [["-uD", "-w0"], `A${line}\nB${line}\nC${line}`, `A${line}\nB${line}\n`],
  ] as const) {
    const result = await run("uniq", args, { fs, commands: textCommands(), stdin: chunks(input, 4096) });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
  }
});

for (const fragmented of [false, true]) for (const args of [["-D"], ["--group"]]) {
  test(`uniq ${args.join(" ")} isolates output from producer and sink mutation (fragmented=${fragmented})`, async t => {
    const fs = await fixture();
    t.after(() => fs.destroy());
    const storage = Buffer.alloc(3 * 65536 + 7, 120);
    storage[storage.length - 1] = 10;
    const expected = Buffer.from(storage);
    const stdout: Uint8Array[] = [];
    let closed = 0;
    const stdin: ByteSource = { async *[Symbol.asyncIterator]() {
      try {
        for (let line = 0; line < (args[0] === "-D" ? 2 : 1); line++) {
          storage.fill(120);
          storage[storage.length - 1] = 10;
          if (fragmented) {
            yield storage.subarray(0, 65536);
            yield storage.subarray(65536);
          } else yield storage;
        }
      } finally { closed++; storage.fill(0); }
    } };
    const result = await textCommands().find(command => command.name === "uniq")!.execute({
      command: "uniq", args, cwd: "/work", env: {}, fs, signal: new AbortController().signal, stdin,
      stdout: { async write(bytes) {
        stdout.push(new Uint8Array(bytes));
        storage.fill(121);
        bytes.fill(0);
        await new Promise<void>(resolve => setImmediate(resolve));
      } },
      stderr: { async write(bytes) { assert.fail(Buffer.from(bytes).toString()); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(closed, 1);
    assert.deepEqual(Buffer.concat(stdout), args[0] === "-D" ? Buffer.concat([expected, expected]) : expected);
  });
}

test("uniq preserves eager failures from borrowed record proxies before publishing any block", async t => {
  const fs = await fixture();
  t.after(() => fs.destroy());
  const storage = new Uint8Array(4 * 65536 + 1).fill(120);
  storage[storage.length - 1] = 10;
  const failure = new Error("borrowed record copy failed");
  let copies = 0;
  let writes = 0;
  let closed = 0;
  const errors: unknown[] = [];
  const record = new Proxy(storage.subarray(0, -1), {
    get(target, property) {
      if (property === "subarray") return (start: number, end: number) => {
        if (++copies === 3) throw failure;
        return target.subarray(start, end);
      };
      return Reflect.get(target, property, target);
    },
  });
  const chunk = new Proxy(storage, {
    get(target, property) {
      if (property === "subarray") return () => record;
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const result = await textCommands().find(command => command.name === "uniq")!.execute({
    command: "uniq", args: ["--group"], cwd: "/work", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() { try { yield chunk; } finally { closed++; } } },
    stdout: { async write() { writes++; } }, stderr: { async write() {} },
    onInternalError(error) { errors.push(error); },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(copies, 3);
  assert.equal(writes, 0);
  assert.equal(closed, 1);
  assert.equal(errors.length, 1);
  assert.equal(errors[0], failure);
});

for (const reason of [false, null, new Error("cancel publication")]) {
  test(`uniq keeps a pending write stable while cancellation closes its producer (${String(reason)})`, async t => {
    const fs = await fixture();
    t.after(() => fs.destroy());
    const controller = new AbortController();
    const storage = Buffer.alloc(65536, 120);
    let closed = 0;
    let release!: () => void;
    const writing = new Promise<void>(resolve => { release = resolve; });
    let retained: Uint8Array | undefined;
    const pending = textCommands().find(command => command.name === "uniq")!.execute({
      command: "uniq", args: ["--group"], cwd: "/work", env: {}, fs, signal: controller.signal,
      stdin: { async *[Symbol.asyncIterator]() {
        try { yield storage; yield storage; yield Uint8Array.of(10); }
        finally { closed++; storage.fill(0); }
      } },
      stdout: { async write(bytes) { retained = bytes; controller.abort(reason); await writing; } },
      stderr: { async write(bytes) { assert.fail(Buffer.from(bytes).toString()); } },
    });
    try {
      await assert.rejects(Promise.resolve(pending), error => error === reason);
      assert.equal(closed, 1);
      assert.ok(retained);
      assert.deepEqual(retained, new Uint8Array(retained.length).fill(120));
    } finally { release(); }
  });
}

for (const failure of [false, null, new Error("sink failed")]) {
  test(`uniq preserves asynchronous sink failure identity and closes the producer (${String(failure)})`, async t => {
    const fs = await fixture();
    t.after(() => fs.destroy());
    const storage = new Uint8Array(65536).fill(120);
    const errors: unknown[] = [];
    let closed = 0;
    let writes = 0;
    let retained: Uint8Array | undefined;
    const result = await textCommands().find(command => command.name === "uniq")!.execute({
      command: "uniq", args: ["--group"], cwd: "/work", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {
        try { yield storage; yield storage; yield Uint8Array.of(10); }
        finally { closed++; storage.fill(0); }
      } },
      stdout: { async write(bytes) {
        writes++;
        retained = bytes;
        await new Promise<void>(resolve => setImmediate(resolve));
        throw failure;
      } },
      stderr: { async write() {} },
      onInternalError(error) { errors.push(error); },
    });
    assert.equal(result.exitCode, 1);
    assert.equal(writes, 1);
    assert.equal(closed, 1);
    assert.equal(errors.length, 1);
    assert.equal(errors[0], failure);
    assert.ok(retained);
    assert.deepEqual(retained, new Uint8Array(retained.length).fill(120));
  });
}

for (const maximum of [16383, 16384, 16385, 65535, 65536, 65537]) {
  test(`public uniq retains output admission at ${maximum} bytes`, async t => {
    const shell = new Shell({ fs: await fixture() }).use(standardCommands());
    t.after(() => shell.dispose());
    const block = new Uint8Array(65536).fill(120);
    let written = 0;
    let closed = 0;
    await assert.rejects(shell.exec("uniq --group", {
      limits: { maxOutputBytes: maximum },
      stdin: { async *[Symbol.asyncIterator]() {
        try { yield block; yield block; yield Uint8Array.of(10); }
        finally { closed++; }
      } },
      stdout: { async write(bytes) { written += bytes.length; } },
    }), error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
    assert.equal(written, Math.floor(maximum / 16384) * 16384);
    assert.equal(closed, 1);
  });
}

test("public uniq retains file input admission before completing a long record", async t => {
  const shell = new Shell({ fs: await fixture({ input: "x".repeat(131072) + "\n" }) }).use(standardCommands());
  t.after(() => shell.dispose());
  let written = 0;
  await assert.rejects(shell.exec("uniq --group /work/input", {
    limits: { maxInputBytes: 65536 },
    stdout: { async write(bytes) { written += bytes.length; } },
  }), error => error instanceof ShellLimitError && error.limit === "maxInputBytes");
  assert.equal(written, 0);
});

test("uniq does not expose retained records to a mutating file writer", async t => {
  const fs = await fixture();
  t.after(() => fs.destroy());
  const write = fs.write!;
  const published: Uint8Array[] = [];
  fs.write = async (...args) => {
    const result = await write(...args);
    published.push(args[3]);
    args[3].fill(0);
    return result;
  };
  const block = new Uint8Array(65536).fill(120);
  const result = await textCommands().find(command => command.name === "uniq")!.execute({
    command: "uniq", args: ["-D", "-", "out"], cwd: "/work", env: {}, fs,
    signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {
      for (let line = 0; line < 3; line++) { yield block; yield block; yield Uint8Array.of(10); }
    } },
    stdout: { async write() { assert.fail("named output must not write stdout"); } },
    stderr: { async write(bytes) { assert.fail(Buffer.from(bytes).toString()); } },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/out")).toString(), ("x".repeat(2 * block.length) + "\n").repeat(3));
  assert.ok(published.length > 2);
  assert.ok(published.every(bytes => bytes.every(byte => byte === 0)));
});

for (const fragmented of [false, true]) for (const delayed of [false, true]) {
  test(`uniq -i compares long keys without folded maps and preserves ownership (fragmented=${fragmented}, -uD=${delayed})`, async t => {
    const fs = await fixture();
    t.after(() => fs.destroy());
    const length = 65543;
    const storage = fragmented ? new Uint8Array(length + 1) : Buffer.alloc(length + 1);
    const output: Uint8Array[] = [];
    let closed = 0;
    let fullLineMaps = 0;
    const map = Uint8Array.prototype.map;
    t.mock.method(Uint8Array.prototype, "map", function (this: Uint8Array, ...args: Parameters<typeof map>) {
      if (this.length === length) fullLineMaps++;
      return map.apply(this, args);
    });
    const result = await textCommands().find(command => command.name === "uniq")!.execute({
      command: "uniq", args: ["--ignore-case", delayed ? "-uD" : "--group=both"],
      cwd: "/work", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {
        try {
          for (const byte of [97, 65, 97]) {
            storage.fill(byte);
            storage[length] = 10;
            if (fragmented) { yield storage.subarray(0, 4096); yield storage.subarray(4096); }
            else yield storage;
          }
        } finally { closed++; storage.fill(0); }
      } },
      stdout: { async write(bytes) {
        output.push(new Uint8Array(bytes));
        if (!delayed) storage.fill(98);
        bytes.fill(0);
        await new Promise<void>(resolve => setImmediate(resolve));
      } },
      stderr: { async write(bytes) { assert.fail(Buffer.from(bytes).toString()); } },
    });
    const lines = [97, 65, 97].map(byte => Buffer.concat([Buffer.alloc(length, byte), Buffer.from("\n")]));
    const expected = delayed ? Buffer.concat(lines.slice(0, 2))
      : Buffer.concat([Buffer.from("\n"), ...lines, Buffer.from("\n")]);
    assert.equal(result.exitCode, 0);
    assert.equal(closed, 1);
    assert.deepEqual(Buffer.concat(output), expected);
    assert.equal(fullLineMaps, 0, "repeated long records must not allocate folded full-line maps");
  });
}
