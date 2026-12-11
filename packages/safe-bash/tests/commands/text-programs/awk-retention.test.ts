import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { CommandRegistry, FsError, toByteSource, type ByteSource, type CommandContext } from "../../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { Shell } from "../../../src/shell/index.js";
import { createTextProgramCommands } from "../../../src/commands/text-programs/index.js";
import { AwkRuntime } from "../../../src/commands/text-programs/awk-runtime.js";
import { AwkParser } from "../../../src/commands/text-programs/awk-syntax.js";
import { AwkArray, inputValue, string, type Scalar } from "../../../src/commands/text-programs/awk-values.js";
import { Budget } from "../../../src/commands/text-programs/shared.js";
import { AwkRetention } from "../../../src/commands/text-programs/awk-retention.js";

function invocation(program: string, env: Record<string, string> = {}, operands: string[] = []) {
  let stdout = "", stderr = "";
  const fs = createMemoryFuseFileSystem();
  const context: CommandContext = {
    command: "awk", args: [program, ...operands], env, cwd: "/", fs: fs,
    signal: new AbortController().signal, stdin: toByteSource(new Uint8Array()),
    stdout: { async write(chunk) { stdout += Buffer.from(chunk).toString(); } },
    stderr: { async write(chunk) { stderr += Buffer.from(chunk).toString(); } },
  };
  return { context, fs, output: () => ({ stdout, stderr }) };
}

for (const [name, program, env, operands] of [
  ["array value", 'BEGIN { a[1]="123456789"; print length(a[1]) }', {}, []],
  ["ENVIRON numeric text", 'BEGIN { print length(ENVIRON["X"]) }', { X: "123456789" }, []],
  ["ARGV value", 'BEGIN { print length(ARGV[1]) }', {}, ["123456789"]],
  ["function scalar parameter", 'function f(x) { print length(x) } BEGIN { f("123456789") }', {}, []],
] as const) {
  test(`awk checks retained ${name} against the existing per-value limit`, async () => {
    const { context, output } = invocation(program, env, [...operands]);
    const command = createTextProgramCommands({ maxBufferBytes: 8, maxSteps: 2048 }).find(item => item.name === "awk")!;
    const result = await command.execute(context);
    assert.equal(result.exitCode, 2);
    assert.match(output().stderr, /text buffer limit/u);
    assert.equal(output().stdout, "");
  });
}

test("awk retires entries belonging only to completed function frames", async () => {
  const program = 'function f(x) { x[1]="x" } BEGIN { f(); f(); print 1 }';
  const { context } = invocation(program);
  let observed: readonly number[] | undefined;
  const inspection = {
    ...context,
    stdout: { async write() {
      const variables = Reflect.get(runtime, "variables") as Map<string, unknown>;
      const liveEntries = [...variables.values()].reduce<number>((sum, value) => sum + (value instanceof AwkArray ? value.entries.size : 0), 0);
      observed = [Reflect.get(runtime, "entries") as number, liveEntries];
    } },
  };
  const runtime = new AwkRuntime(new AwkParser(program).parse(), inspection, new Budget(inspection, { maxBufferBytes: 16 }), new AwkRetention(1024), [], []);
  assert.equal(await runtime.run(), 0);
  assert.deepEqual(observed, [1, 1]);
});

test("public Shell enforces an explicit aggregate independently of per-value admission", async context => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()), commands: new CommandRegistry(createTextProgramCommands({ maxRetainedBytes: 1024 })) });
  context.after(() => shell.dispose());
  const result = await shell.exec('awk \'BEGIN { x=sprintf("%100s", ""); for(i=0;i<34;i++) a[i]=x; print "unbounded" }\'');
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /retained.*limit/u);
  assert.equal(result.stdout, "");
});

for (const kind of ["input", "output"] as const) {
  test(`awk reserves a retained ${kind} name before host work`, async () => {
    const name = kind === "input" ? "/input" : "/output";
    const program = kind === "input" ? `BEGIN { getline x < "${name}" }` : `BEGIN { print "x" > "${name}" }`;
    for (const extra of [-1, 0]) {
      const { context, fs } = invocation(program);
      await writeFuseFile(fs, name, new Uint8Array());
      const retention = new AwkRetention(30 + name.length + extra);
      let calls = 0;
      const open = context.fs.open.bind(context.fs);
      context.fs.open = async (...args) => { calls++; return open(...args); };
      const openSnapshot = context.fs.openSnapshot!.bind(context.fs);
      context.fs.openSnapshot = async (...args) => { calls++; return openSnapshot(...args); };
      const runtime = new AwkRuntime(new AwkParser(program).parse(), context, new Budget(context, { maxBufferBytes: 64 }), retention, [], []);
      if (extra < 0) await assert.rejects(runtime.run(), /retained.*limit/u);
      else assert.equal(await runtime.run(), 0);
      assert.equal(calls, extra < 0 ? 0 : 1);
      assert.equal(retention.retainedBytes, 0);
    }
  });
}

test("awk cleanup joins all readers without replacing an execution failure", async () => {
  const program = 'BEGIN { getline a < "/a"; getline b < "/b"; x=1/0 }';
  const { context, fs } = invocation(program);
  for (const path of ["/a", "/b"]) await writeFuseFile(fs, path, Buffer.from("x\nsuffix"));
  let secondClosing!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { secondClosing = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const first = await context.fs.lookup(context.fs.root, Buffer.from("a"));
  await context.fs.forget(first.ino, 1);
  const releaseHandle = context.fs.release.bind(context.fs);
  context.fs.release = async (ino, fh) => {
    await releaseHandle(ino, fh);
    if (ino === first.ino) throw false;
    secondClosing(); await gate;
  };
  const retention = new AwkRetention(128);
  const runtime = new AwkRuntime(new AwkParser(program).parse(), context, new Budget(context, {}), retention, [], []);
  let settled = false;
  const result = runtime.run();
  void result.then(() => { settled = true; }, () => { settled = true; });
  try {
    await entered;
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(settled, false, "a rejected close must not bypass another cooperative close");
  } finally { release(); }
  await assert.rejects(result, /division by zero/u);
  assert.equal(retention.retainedBytes, 0);
});

test("retained text admission is exact, transactional, cancellation-first and reusable", () => {
  const controller = new AbortController();
  const retention = new AwkRetention(8, controller.signal);
  assert.equal(retention.replace(0, 8, () => "owned"), "owned");
  let allocations = 0;
  assert.throws(() => retention.replace(0, 1, () => { allocations++; }), /retained.*limit/u);
  assert.equal(allocations, 0);
  assert.equal(retention.retainedBytes, 8);
  assert.throws(() => retention.replace(8, 4, () => { throw false; }), error => Object.is(error, false));
  assert.equal(retention.retainedBytes, 8);
  retention.replace(8, 3, () => undefined);
  assert.equal(retention.retainedBytes, 3);
  controller.abort(null);
  assert.throws(() => retention.replace(0, 100, () => undefined), error => Object.is(error, null));
  retention.release(3);
  assert.equal(retention.retainedBytes, 0);
  assert.throws(() => retention.release(1), /retained text release/u);
  for (const capacity of [-1, NaN, 1.5, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => new AwkRetention(capacity), /capacity/u);
  const zero = new AwkRetention(0);
  zero.replace(0, 0, () => undefined);
  assert.throws(() => zero.replace(0, 1, () => undefined), /retained.*limit/u);
});

test("awk initialization charges defaults, ENVIRON and ARGV and rolls back a refusal", () => {
  const { context } = invocation("BEGIN {}", { X: "12" });
  for (const capacity of [29, 36, 37]) {
    const retention = new AwkRetention(capacity);
    const create = () => new AwkRuntime(new AwkParser("BEGIN {}").parse(), context, new Budget(context, {}), retention, ["abc"], []);
    if (capacity < 37) { assert.throws(create, /retained.*limit/u); assert.equal(retention.retainedBytes, 0); }
    else { create(); assert.equal(retention.retainedBytes, 37); }
  }
});

test("awk scalar and array replacement preserve old state on refusal and preserve raw numeric text", async () => {
  const { context } = invocation("BEGIN {}");
  const retention = new AwkRetention(45);
  const runtime = new AwkRuntime(new AwkParser("BEGIN {}").parse(), context, new Budget(context, {}), retention, [], []);
  const set = Reflect.get(runtime, "set") as (name: string, value: Scalar) => void;
  const variables = Reflect.get(runtime, "variables") as Map<string, unknown>;
  const value = inputValue("00012");
  set.call(runtime, "x", value);
  assert.deepEqual(variables.get("x"), value);
  assert.notEqual(variables.get("x"), value, "stored numeric text owns a fresh scalar");
  assert.equal(retention.retainedBytes, 35);
  assert.throws(() => set.call(runtime, "x", string("x".repeat(16))), /retained.*limit/u);
  assert.deepEqual(variables.get("x"), value);
  assert.equal(retention.retainedBytes, 35);
  set.call(runtime, "x", string(""));
  const array = Reflect.get(runtime, "array").call(runtime, "a") as AwkArray;
  const arraySet = Reflect.get(runtime, "arraySet") as (array: AwkArray, key: string, value: Scalar) => void;
  const bytes = string("\0\xff\x80".repeat(4) + "ab");
  arraySet.call(runtime, array, "k", bytes);
  assert.equal(retention.retainedBytes, 45);
  assert.deepEqual(array.entries.get("k"), bytes);
  assert.notEqual(array.entries.get("k"), bytes);
  assert.throws(() => arraySet.call(runtime, array, "k", string("x".repeat(15))), /retained.*limit/u);
  assert.throws(() => arraySet.call(runtime, array, "new", string("")), /retained.*limit/u);
  assert.deepEqual([...array.entries], [["k", bytes]]);
  assert.equal(Reflect.get(runtime, "entries"), 2);
  assert.equal(retention.retainedBytes, 45);
  await runtime.run();
  assert.equal(retention.retainedBytes, 0);
});

test("awk record, fields and NF replacement are atomic under aggregate admission", async () => {
  const { context } = invocation("BEGIN {}");
  const retention = new AwkRetention(52);
  const runtime = new AwkRuntime(new AwkParser("BEGIN {}").parse(), context, new Budget(context, {}), retention, [], []);
  const setRecord = Reflect.get(runtime, "setRecord") as (record: string) => Promise<void>;
  await setRecord.call(runtime, "12345678901");
  assert.equal(retention.retainedBytes, 52);
  const fields = Reflect.get(runtime, "fields");
  await assert.rejects(setRecord.call(runtime, "123456789012"), /retained.*limit/u);
  assert.equal(Reflect.get(runtime, "record"), "12345678901");
  assert.equal(Reflect.get(runtime, "fields"), fields);
  const set = Reflect.get(runtime, "set") as (name: string, value: Scalar) => void;
  assert.throws(() => set.call(runtime, "NF", inputValue("2")), /retained.*limit/u);
  assert.equal(Reflect.get(runtime, "fields"), fields);
  assert.equal(retention.retainedBytes, 52);
  await setRecord.call(runtime, "a b");
  assert.equal(retention.retainedBytes, 35);
  const reference = await Reflect.get(runtime, "reference").call(runtime, { kind: "field", index: { kind: "number", value: 1 } });
  assert.throws(() => reference.set(string("x".repeat(12))), /retained.*limit/u);
  assert.equal(Reflect.get(runtime, "record"), "a b");
  assert.equal(retention.retainedBytes, 35);
  await runtime.run();
  assert.equal(retention.retainedBytes, 0);
});

test("awk split replacement admits the entire new array before clearing the old cells", async () => {
  const { context } = invocation("BEGIN {}");
  const retention = new AwkRetention(38);
  const runtime = new AwkRuntime(new AwkParser("BEGIN {}").parse(), context, new Budget(context, {}), retention, [], []);
  const array = Reflect.get(runtime, "array").call(runtime, "a") as AwkArray;
  Reflect.get(runtime, "arraySet").call(runtime, array, "old", string("x"));
  const split = (value: string) => Reflect.get(runtime, "call").call(runtime, "split", [
    { kind: "string", value }, { kind: "variable", name: "a" }, { kind: "string", value: "," },
  ]) as Promise<unknown>;
  await assert.rejects(split("a,b,c,d,e"), /retained.*limit/u);
  assert.deepEqual([...array.entries], [["old", string("x")]]);
  assert.equal(retention.retainedBytes, 34);
  await split("a,b,c,d");
  assert.equal(array.entries.size, 4);
  assert.equal(retention.retainedBytes, 38);
  await split("");
  assert.equal(array.entries.size, 0);
  assert.equal(retention.retainedBytes, 30);
  await runtime.run();
  assert.equal(retention.retainedBytes, 0);
});

for (const [name, program, expected] of [
  ["overwrite/delete/clear", 'BEGIN { a["k"]="12345678"; print 1 > "/dev/stderr"; a["k"]="x"; print 2 > "/dev/stderr"; delete a["k"]; print 3 > "/dev/stderr"; a["j"]="z"; delete a; print 4 > "/dev/stderr" }', [39, 32, 30, 30]],
  ["array aliases", 'function f(x,y) { x["j"]="z"; print 1 > "/dev/stderr" } BEGIN { a["k"]="xx"; f(a,a); print 2 > "/dev/stderr"; delete a; print 3 > "/dev/stderr" }', [35, 35, 30]],
  ["scalar parameter slots", 'function f(x) { print 1 > "/dev/stderr" } BEGIN { v="abcd"; f(v); print 2 > "/dev/stderr" }', [38, 34]],
  ["nested local array owners", 'function g(y) { y["j"]="z" } function f(x) { x["k"]="12"; g(x); print 1 > "/dev/stderr" } BEGIN { f(); print 2 > "/dev/stderr" }', [35, 30]],
] as const) {
  test(`awk releases retired ${name} without recounting or double-charging aliases`, async () => {
    const { context } = invocation(program);
    const retention = new AwkRetention(45);
    const observed: number[] = [];
    const inspection = { ...context, stderr: { async write() { observed.push(retention.retainedBytes); } } };
    const runtime = new AwkRuntime(new AwkParser(program).parse(), inspection, new Budget(inspection, {}), retention, [], []);
    assert.equal(await runtime.run(), 0);
    assert.deepEqual(observed, expected);
    assert.equal(retention.retainedBytes, 0);
  });
}

test("awk failed frame initialization releases earlier scalar and borrowed array bindings", async () => {
  const program = 'function f(x,y,z) { print "bad" } BEGIN { a[1]="v"; f(a,"1234","5678") }';
  const { context } = invocation(program);
  const retention = new AwkRetention(38);
  const runtime = new AwkRuntime(new AwkParser(program).parse(), context, new Budget(context, {}), retention, [], []);
  await assert.rejects(runtime.run(), /retained.*limit/u);
  assert.equal(retention.retainedBytes, 0);
  assert.equal(Reflect.get(runtime, "entries"), 0);
});

test("awk EOF input names remain charged until close and output names release on close", async () => {
  for (const input of [true, false]) {
    const program = input
      ? 'BEGIN { getline x < "/input"; getline x < "/input"; print 1 > "/dev/stderr"; close("/input"); print 2 > "/dev/stderr"; getline x < "/other"; print 3 > "/dev/stderr" }'
      : 'BEGIN { print "x" > "/first"; print "y" > "/first"; print 1 > "/dev/stderr"; close("/first"); print 2 > "/dev/stderr"; print "z" > "/other"; print 3 > "/dev/stderr" }';
    const { context, fs } = invocation(program);
    for (const path of ["/input", "/first", "/other"]) await writeFuseFile(fs, path, new Uint8Array());
    let opens = 0, appends = 0;
    const open = context.fs.open.bind(context.fs), append = context.fs.append!.bind(context.fs);
    context.fs.open = async (...args) => { opens++; return open(...args); };
    const openSnapshot = context.fs.openSnapshot!.bind(context.fs);
    context.fs.openSnapshot = async (...args) => { opens++; return openSnapshot(...args); };
    context.fs.append = async (...args) => { appends++; return append(...args); };
    const retention = new AwkRetention(36);
    const observed: number[] = [];
    const inspection = { ...context, stderr: { async write() { observed.push(retention.retainedBytes); } } };
    const runtime = new AwkRuntime(new AwkParser(program).parse(), inspection, new Budget(inspection, {}), retention, [], []);
    assert.equal(await runtime.run(), 0);
    assert.deepEqual(observed, [36, 30, 36]);
    assert.equal(opens, input ? 2 : 3);
    assert.equal(appends, input ? 0 : 1);
    assert.equal(retention.retainedBytes, 0);
  }
});

test("awk failed output publication releases its admitted name without losing the I/O failure", async () => {
  const program = 'BEGIN { print "x" > "/target" }';
  const { context } = invocation(program);
  const retention = new AwkRetention(37);
  const error = new FsError("EIO");
  context.fs.create = async () => { assert.equal(retention.retainedBytes, 37); throw error; };
  const runtime = new AwkRuntime(new AwkParser(program).parse(), context, new Budget(context, {}), retention, [], []);
  await assert.rejects(runtime.run(), reason => {
    assert.ok(reason instanceof FsError);
    assert.equal(reason.code, error.code);
    assert.equal(reason.path, "/target");
    assert.equal(reason.message, `${error.message} '/target'`);
    assert.equal(reason.cause, error);
    return true;
  });
  assert.equal(retention.retainedBytes, 0);
});

for (const main of [false, true]) {
  for (const mode of ["execution", "cleanup", "cancellation"] as const) {
    test(`awk ${main ? "main" : "named"} reader cleanup preserves ${mode} priority and falsey reasons`, async () => {
      const program = main ? '{ print "x"; exit }' : 'BEGIN { getline x < "/input"; print "x" }';
      const { context, fs } = invocation(program);
      await writeFuseFile(fs, "/input", Buffer.from("a\nsuffix"));
      const controller = new AbortController();
      let returns = 0;
      const source = {
        [Symbol.asyncIterator]() {
          let pulled = false;
          return {
            async next() {
              if (pulled) return { done: true as const, value: undefined };
              pulled = true;
              return { done: false as const, value: Buffer.from("a\nsuffix") };
            },
            async return() {
              returns++;
              if (mode === "cancellation") controller.abort(0);
              throw false;
            },
          };
        },
      };
      const release = context.fs.release.bind(context.fs);
      context.fs.release = async (...args) => {
        await release(...args);
        returns++;
        if (mode === "cancellation") controller.abort(0);
        throw false;
      };
      const configured = {
        ...context, signal: controller.signal, stdin: main ? source : context.stdin,
        stdout: { async write() { if (mode !== "cleanup") throw null; } },
      };
      const retention = new AwkRetention(128, controller.signal);
      const runtime = new AwkRuntime(new AwkParser(program).parse(), configured, new Budget(configured, {}), retention, [], []);
      await assert.rejects(runtime.run(), error => Object.is(error, mode === "execution" ? null : mode === "cleanup" ? false : 0));
      assert.equal(returns, 1);
      assert.equal(retention.retainedBytes, 0);
    });
  }
}

test("awk shares one aggregate across main input, named readers, fields and array values", async () => {
  const program = '{ a[1]=$0; getline x < "/side"; print 1 }';
  const { context, fs } = invocation(program);
  await writeFuseFile(fs, "/side", Buffer.from("b\nz\n"));
  const release = context.fs.release.bind(context.fs);
  // Main block=8, record/field/array each=1, key=1, FILENAME=1,
  // defaults=30, side name=5: 48 before acquiring the four-byte side block.
  for (const capacity of [51, 53]) {
    let sideClosed = false;
    context.fs.release = async (...args) => { sideClosed = true; await release(...args); };
    const configured = { ...context, stdin: toByteSource(Buffer.from("a\nsuffix")) };
    const retention = new AwkRetention(capacity);
    const limitedProgram = new AwkParser(program.replace("print 1", "exit")).parse();
    const runtime = new AwkRuntime(limitedProgram, configured, new Budget(configured, {}), retention, [], []);
    if (capacity === 51) await assert.rejects(runtime.run(), /retained.*limit/u);
    else assert.equal(await runtime.run(), 0);
    assert.equal(sideClosed, true);
    assert.equal(retention.retainedBytes, 0);
  }
});

test("awk current aggregate preserves small maxBufferBytes and isolates repeated Shell invocations", async context => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()), commands: new CommandRegistry(createTextProgramCommands({ maxBufferBytes: 13 })) });
  context.after(() => shell.dispose());
  for (let invocation = 0; invocation < 2; invocation++) {
    const result = await shell.exec('awk \'BEGIN { a[1]="123456"; a[2]="654321"; print length(a) }\'');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "2\n");
  }
});

for (const mode of ["run", "runSyncOrAsync"] as const) test(`awk terminal main close releases blocks before END without waiting ahead of named cleanup: ${mode}`, async () => {
  const program = '{ getline a < "/named"; exit } END { print length(a) > "/dev/stderr"; getline b < "/named"; print b > "/dev/stderr" }';
  const { context, fs } = invocation(program);
  await writeFuseFile(fs, "/named", Buffer.from("a\nb\n"));
  let mainStarted!: () => void, releaseMain!: () => void;
  const entered = new Promise<void>(resolve => { mainStarted = resolve; });
  const blocked = new Promise<void>(resolve => { releaseMain = resolve; });
  const closes: string[] = [];
  const source = (main: boolean) => ({
    [Symbol.asyncIterator]() {
      let read = false;
      return {
        async next() {
          if (read) return { done: true as const, value: undefined };
          read = true;
          return { done: false as const, value: Buffer.from(main ? "m\nsuffix" : "a\nb\n") };
        },
        async return() {
          closes.push(main ? "main" : "named");
          if (main) { mainStarted(); await blocked; }
          else releaseMain();
          return { done: true as const, value: undefined };
        },
      };
    },
  });
  const release = context.fs.release.bind(context.fs);
  context.fs.release = async (...args) => { closes.push("named"); releaseMain(); await release(...args); };
  const retention = new AwkRetention(64);
  const observed: [string, number][] = [];
  const configured = {
    ...context, stdin: source(true),
    stderr: { async write(chunk: Uint8Array) { observed.push([Buffer.from(chunk).toString(), retention.retainedBytes]); } },
  };
  const runtime = new AwkRuntime(new AwkParser(program).parse(), configured, new Budget(configured, {}), retention, [], []);
  const work = runtime[mode]();
  try {
    await entered;
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual([...closes], ["main", "named"]);
  } finally { releaseMain(); await work; }
  assert.deepEqual(observed, [["1\n", 44], ["b\n", 41]]);
  assert.equal(retention.retainedBytes, 0);
});

for (const [name, program, expected] of [
  ["array", 'BEGIN { a[1]="second"; print a[1] }', "second\n"],
  ["split", 'BEGIN { print split("x:y:z", a, ":"), a[2] }', "3 y\n"],
  ["ENVIRON", 'BEGIN { print ENVIRON["X"] }', "second\n"],
  ["OFMT", 'BEGIN { OFMT="%g"; print 1.25 }', "1.25\n"],
  ["CONVFMT", 'BEGIN { CONVFMT="%g"; print 1.25 "" }', "1.25\n"],
  ["FS/OFS", 'BEGIN { FS=":"; OFS="|"; print FS,OFMT,CONVFMT }', ":|%.6g|%.6g\n"],
] as const) {
  for (const independent of [false, true]) test(`repeated awk accounts for retained defaults before ${name}: independent shells=${independent}`, async context => {
    const firstShell = new Shell({ fs: (createMemoryFuseFileSystem()), env: { X: independent ? "first" : "second" }, commands: new CommandRegistry(createTextProgramCommands()) });
    const shell = independent ? new Shell({ fs: (createMemoryFuseFileSystem()), env: { X: "second" }, commands: new CommandRegistry(createTextProgramCommands()) }) : firstShell;
    context.after(async () => { await firstShell.dispose(); if (independent) await shell.dispose(); });
    for (let round = 0; round < 3; round++) {
      const first = await firstShell.exec('awk \'BEGIN { FS=":"; OFS="|"; OFMT="%.1f"; CONVFMT="%.1f"; print "first" }\'');
      assert.deepEqual([first.exitCode, first.stdout, first.stderr], [0, "first\n", ""]);
      const second = await shell.exec(`awk '${program}'`);
      assert.deepEqual([second.exitCode, second.stdout, second.stderr], [0, expected, ""]);
    }
  });
}

test("awk admits defaults into each independent retention", async () => {
  for (const separator of [undefined, "", ":", ":::"]) {
    const first = invocation('BEGIN { print "first" }');
    const initial = new AwkRuntime(new AwkParser(first.context.args[0]!).parse(), first.context, new Budget(first.context, {}), new AwkRetention(Infinity), [], []);
    const initialBytes = initial.retention.retainedBytes;
    assert.equal(await initial.runSyncOrAsync(), 0);
    const second = invocation('BEGIN { a[1]="second"; print a[1] }');
    const retention = new AwkRetention(Infinity);
    const reused = new AwkRuntime(new AwkParser(second.context.args[0]!).parse(), second.context, new Budget(second.context, {}), retention, [], [], separator);
    assert.notEqual(reused, initial, "each invocation owns its runtime and retention");
    assert.equal(retention.retainedBytes, initialBytes - 1 + (separator ?? " ").length);
    assert.equal(await reused.runSyncOrAsync(), 0);
    assert.deepEqual(second.output(), { stdout: "second\n", stderr: "" });
    assert.equal(retention.retainedBytes, 0);
  }
});

test("awk cleanup balances textual ARGC before an independent run", async () => {
  const first = invocation('BEGIN { ARGC="tenant"; print "first" }');
  const retention = new AwkRetention(Infinity);
  const runtime = new AwkRuntime(new AwkParser(first.context.args[0]!).parse(), first.context, new Budget(first.context, {}), retention, [], []);
  assert.equal(await runtime.runSyncOrAsync(), 0);
  assert.equal(retention.retainedBytes, 0);
  const second = invocation('BEGIN { a[1]="second"; print ARGC,a[1] }');
  const fresh = new AwkRetention(Infinity);
  const reused = new AwkRuntime(new AwkParser(second.context.args[0]!).parse(), second.context, new Budget(second.context, {}), fresh, [], []);
  assert.notEqual(reused, runtime);
  assert.equal(await reused.runSyncOrAsync(), 0);
  assert.deepEqual(second.output(), { stdout: "1 second\n", stderr: "" });
  assert.equal(fresh.retainedBytes, 0);
});

test("overlapping shells keep awk input and environment accounting independent", async context => {
  const firstShell = new Shell({ fs: (createMemoryFuseFileSystem()), env: { X: "first" }, commands: new CommandRegistry(createTextProgramCommands()) });
  const secondShell = new Shell({ fs: (createMemoryFuseFileSystem()), env: { X: "second" }, commands: new CommandRegistry(createTextProgramCommands()) });
  context.after(async () => { await firstShell.dispose(); await secondShell.dispose(); });
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const stdin: ByteSource = { async *[Symbol.asyncIterator]() {
    entered();
    await gate;
    yield Buffer.from("alpha:10\n");
  } };
  const first = firstShell.exec('awk \'BEGIN { FS=":" } { print ENVIRON["X"],$1,$2 }\'', { stdin });
  try {
    await started;
    const second = await secondShell.exec('awk \'BEGIN { a[1]="second"; print ENVIRON["X"],a[1] }\'');
    assert.deepEqual([second.exitCode, second.stdout, second.stderr], [0, "second second\n", ""]);
  } finally { release(); }
  const result = await first;
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "first alpha 10\n", ""]);
});

test("a record-reading awk run cannot corrupt another shell's aggregation", async context => {
  const firstShell = new Shell({ fs: (createMemoryFuseFileSystem()), env: { X: "first" }, commands: new CommandRegistry(createTextProgramCommands()) });
  const secondShell = new Shell({ fs: (createMemoryFuseFileSystem()), env: { X: "second" }, commands: new CommandRegistry(createTextProgramCommands()) });
  context.after(async () => { await firstShell.dispose(); await secondShell.dispose(); });
  const first = await firstShell.exec("awk '{print $1}'", { stdin: "1 2\n3 4\n" });
  assert.deepEqual([first.exitCode, first.stdout, first.stderr], [0, "1\n3\n", ""]);
  const second = await secondShell.exec('awk \'{ sum[$1]+=$2 } END { print ENVIRON["X"],sum["alice"],sum["bob"] }\'', { stdin: "alice 10\nbob 20\nalice 15\n" });
  assert.deepEqual([second.exitCode, second.stdout, second.stderr], [0, "second 25 20\n", ""]);
});
