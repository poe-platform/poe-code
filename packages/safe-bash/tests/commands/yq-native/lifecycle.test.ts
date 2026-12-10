import { mkdirFusePath, readFuseDirectory, readFuseFile, removeFusePath, renameFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { test } from "node:test";
import { Composer, Document, Lexer } from "yaml";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { FsError, type InvocationCleanup, type ByteSource } from "../../../src/contracts/index.js";
import { createMikeYqCommand } from "safe-bash-command-yq/mike";
import { run } from "./helpers.js";

for (const [name, input, limit] of [
  ["maxInputBytes", "12345", 4], ["maxDocumentBytes", "a: abcdefgh", 4],
  ["maxScalarBytes", '"abcdef"', 4], ["maxNodes", "[1,2,3]", 2],
  ["maxDepth", "[[[[1]]]]", 2], ["maxSteps", "[1,2,3]", 2],
  ["maxParserNodes", "[1,2,3,4]", 2],
] as const) test(`bounded ${name}`, async () => {
  const result = await run(["."], input, {}, { limits: { [name]: limit } });
  assert.equal(result.status, 1); assert.match(result.stderr, new RegExp(name, "u"));
});

test("document admission precedes library lexing", async context => {
  let called = false;
  const lex = Lexer.prototype.lex;
  context.mock.method(Lexer.prototype, "lex", function (this: Lexer, ...args: Parameters<typeof lex>) { called = true; return lex.apply(this, args); });
  const result = await run(["."], "a: abcdefgh", {}, { limits: { maxDocumentBytes: 4 } });
  assert.equal(result.status, 1); assert.equal(called, false);
});

test("huge requested indentation fails before string allocation", async () => {
  const result = await run(["-I2147483647", "."], "a: [1]", {}, { limits: { maxOutputBytes: 1024 } });
  assert.equal(result.status, 1); assert.match(result.stderr, /maxOutputBytes/u);
});

test("alias expansion is bounded for JSON", async () => {
  const result = await run(["-o=json", "."], "base: &base [1]\nrefs: [*base, *base, *base]", {}, { limits: { maxAliases: 2 } });
  assert.equal(result.status, 1); assert.match(result.stderr, /maxAliases/u);
});

test("null input and help never acquire supplied stdin", async () => {
  const stdin: ByteSource = { [Symbol.asyncIterator]() { throw new Error("stdin must not be acquired"); } };
  assert.equal((await run(["-n", ".a = 1"], "", { stdin })).status, 0);
  assert.equal((await run(["--help"], "", { stdin })).status, 0);
});

test("empty chunks yield to timers and return the producer", async () => {
  const controller = new AbortController();
  const reason = new Error("cancelled"); let produced = 0; let returned = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stdin = (async function* () { timer = setTimeout(() => controller.abort(reason), 0); try { for (; produced < 4096; produced++) yield new Uint8Array(); } finally { returned = true; } })();
  try { await assert.rejects(run(["."], "", { signal: controller.signal, stdin }), error => error === reason); assert.ok(produced < 4096); assert.equal(returned, true); }
  finally { clearTimeout(timer); }
});

test("native reads honor the remaining input budget", async context => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/input", Buffer.from("1"));
  const fs = memory;
  const read = fs.read.bind(fs);
  const sizes: number[] = [];
  context.mock.method(fs, "read", async (...args: Parameters<typeof read>) => {
    sizes.push(args[3]);
    return read(...args);
  });
  assert.equal((await run([".", "/input"], "", { fs }, { limits: { maxInputBytes: 32 } })).status, 0);
  assert.deepEqual(sizes, [33, 32]);
});

for (const args of [[".", "/input"], ["-p=json", ".", "/input"], ["-i", ".", "/input"], ["--from-file", "/input", "-n"]]) {
  test(`oversized retained input refuses before reading: ${args.join(" ")}`, async context => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/input", Buffer.from("12345"));
    const fixtureFs = { ...memory };
    const fs = memory;
    let reads = 0;
    context.mock.method(fs, "read", async () => { reads++; throw new Error("read before input admission"); });
    const result = await run(args, "", { fs }, { limits: { maxInputBytes: 4 } });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /maxInputBytes/);
    assert.equal(reads, 0);
    assert.equal(Buffer.from(await readFuseFile(fixtureFs, "/input")).toString(), "12345");
  });
}

for (const args of [[".", "/input", "/input"], ["-p=json", ".", "/input", "/input"], ["-i", ".", "/input"]]) {
  test(`native input allowance decreases across reads: ${args.join(" ")}`, async context => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/input", Buffer.from("1"));
    const fs = memory, read = fs.read.bind(fs);
    const requests: number[] = [];
    context.mock.method(fs, "read", async (...parameters: Parameters<typeof read>) => {
      requests.push(parameters[3]);
      return read(...parameters);
    });
    assert.equal((await run(args, "", { fs }, { limits: { maxInputBytes: 2 } })).status, 0);
    assert.deepEqual(requests, args[0] === "-i" ? [3, 2] : [3, 2, 2, 1]);
  });
}

test("late native handle admission is cleaned after concurrent invocation close", async context => {
  const memory = createMemoryFuseFileSystem(); await writeFuseFile(memory, "/input", Buffer.from("a: 1\n"));
  const fs = memory;
  let release!: () => void; let opened!: () => void; let cleanup: InvocationCleanup | undefined;
  const admitted = new Promise<void>(resolve => { opened = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const open = fs.open.bind(fs);
  let releases = 0;
  const close = fs.release.bind(fs);
  context.mock.method(fs, "open", async (...args: Parameters<typeof open>) => {
    opened(); await gate;
    return open(args[0], { access: "read" });
  });
  context.mock.method(fs, "release", async (...args: Parameters<typeof close>) => { releases++; await close(...args); });
  const pending = run(["-i", ".a = 2", "/input"], "", { fs, registerCleanup(callback) { cleanup ??= callback; } });
  const rejected = assert.rejects(pending);
  await admitted;
  const closing = cleanup!();
  release(); await closing; await rejected;
  assert.equal(releases, 1);
  assert.deepEqual((await readFuseDirectory(memory, "/")).map(entry => Buffer.from(entry.name).toString("utf8")), ["input"]);
  assert.equal(Buffer.from(await readFuseFile(memory, "/input")).toString(), "a: 1\n");
});

test("JSON containers never materialize through plain-object JSON.parse", async context => {
  const parse = JSON.parse;
  let parsedScalars = 0;
  context.mock.method(JSON, "parse", (text: string) => {
    assert.ok(!text.startsWith("{") && !text.startsWith("["));
    parsedScalars++;
    return parse(text);
  });
  assert.deepEqual(await run(["-p=json", "-o=json", "-I0", "."], '{"a":1,"a":2,"items":[true,null]}'), { status: 0, stdout: '{"a":1,"a":2,"items":[true,null]}\n', stderr: "" });
  assert.ok(parsedScalars > 0);
});

test("duplicate JSON member admission is bounded before output", async () => {
  const result = await run(["-p=json", "-o=json", "."], '{"a":1,"a":2,"a":3}', {}, { limits: { maxParserNodes: 4 } });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /maxParserNodes/u);
});

test("quoted-indentation workspace refusal preserves the original in-place file", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = 'a: "one\ntwo"\n';
  await writeFuseFile(fs, "/input", Buffer.from(input));
  const result = await run(["-i", ".", "/input"], "", { fs: fs }, { limits: { maxDocumentBytes: Buffer.byteLength(input) } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /maxDocumentBytes/u);
  assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => Buffer.from(entry.name).toString("utf8")), ["input"]);
});

test("a known first quote error does not allocate later document error records", async () => {
  assert.deepEqual(await run(["."], 'a: "bad\n---\n'.repeat(80), {}, { limits: { maxNodes: 64 } }), { status: 1, stdout: "", stderr: "Error: bad file '-': yaml: while scanning a quoted scalar at line 1, column 4: line 2: found unexpected document indicator\n" });
});

test("wildcard backtracking consumes the configured work budget", async () => {
  const result = await run([`.a == "*${"a".repeat(64)}b"`], `a: ${"a".repeat(1024)}\n`, {}, { limits: { maxSteps: 20_000 } });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /maxSteps/u);
});

for (const phase of ["open", "publish"] as const) for (const reason of [false, new Error("writer cancellation")]) test(`direct execute drains native ${phase} without external cleanup: ${String(reason)}`, async context => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/input", Buffer.from("a: 1\n"));
  const fixtureFs = { ...memory };
  const fs = memory;
  const controller = new AbortController();
  let release!: () => void; let entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const admitted = new Promise<void>(resolve => { entered = resolve; });
  let finished = false; let settled = false;
  if (phase === "open") {
    const open = fs.open.bind(fs);
    context.mock.method(fs, "open", async (...args: Parameters<typeof open>) => {
      entered(); await gate;
      const handle = await open(args[0], { access: "read" });
      finished = true; return handle;
    });
  } else {
    const publish = fs.publish!.bind(fs);
    fs.publish = async (...args: Parameters<typeof publish>) => {
      const bytes: Uint8Array[] = [];
      for await (const chunk of args[2]) bytes.push(new Uint8Array(chunk));
      entered(); await gate;
      const options = { ...args[3] };
      delete options.signal;
      const result = await publish(args[0], args[1], (async function* () { yield* bytes; })(), options);
      finished = true;
      return result;
    };
  }
  const pending = run(["-i", ".a = 2", "/input"], "", { fs, signal: controller.signal });
  void pending.then(() => { settled = true; }, () => { settled = true; });
  const rejected = assert.rejects(pending, error => error === reason);
  await admitted; controller.abort(reason);
  try {
    await new Promise<void>(resolve => { setImmediate(resolve); });
    assert.equal(settled, false); assert.equal(finished, false);
    assert.equal(Buffer.from(await readFuseFile(fixtureFs, "/input")).toString(), "a: 1\n");
  } finally { release(); }
  await rejected;
  assert.equal(finished, true);
  assert.deepEqual((await readFuseDirectory(memory, "/")).map(entry => Buffer.from(entry.name).toString("utf8")), ["input"]);
  assert.equal(Buffer.from(await readFuseFile(fixtureFs, "/input")).toString(), phase === "open" ? "a: 1\n" : "a: 2\n");
});

test("pending source next is drained and iterator returned exactly once", async () => {
  let release!: () => void; let entered!: () => void; let cleanup: InvocationCleanup | undefined; let returns = 0;
  const gate = new Promise<IteratorResult<Uint8Array>>(resolve => { release = () => resolve({ done: false, value: Buffer.from("1") }); });
  const started = new Promise<void>(resolve => { entered = resolve; });
  const stdin: ByteSource = { [Symbol.asyncIterator]() { return { next() { entered(); return gate; }, async return() { returns++; return { done: true, value: undefined }; } }; } };
  const pending = run(["."], "", { stdin, registerCleanup(callback) { cleanup ??= callback; } });
  const rejected = assert.rejects(pending); await started;
  let closed = false; const closing = Promise.resolve(cleanup!()).then(() => { closed = true; });
  await Promise.resolve(); assert.equal(closed, false);
  release(); await closing; await rejected; assert.equal(returns, 1);
});

test("invalid limit configuration is rejected synchronously", () => {
  assert.throws(() => createMikeYqCommand({ limits: { maxDepth: 0 } }), /invalid yq limit/u);
});

test("input buffer reuse preserves owned bytes", async () => {
  const data = Buffer.from("[1,");
  const stdin = (async function* () { yield data; data.set(Buffer.from("2]\n")); yield data; data.fill(0); })();
  assert.equal((await run(["-o=json", "-I0", "."], "", { stdin })).stdout, "[1,2]\n");
});

test("node admission precedes recursive library composition", async context => {
  let called = false;
  const next = Composer.prototype.next;
  context.mock.method(Composer.prototype, "next", function (this: Composer, ...args: Parameters<typeof next>) { called = true; return next.apply(this, args); });
  const result = await run(["."], "[1,2,3]", {}, { limits: { maxNodes: 2 } });
  assert.equal(result.status, 1); assert.equal(called, false);
});

test("primary falsey sink failure survives rejecting producer cleanup", async () => {
  const stdin: ByteSource = { [Symbol.asyncIterator]() { let sent = false; return {
    async next() { if (sent) return { done: true, value: undefined }; sent = true; return { done: false, value: Buffer.from("1") }; },
    async return() { throw new Error("cleanup failed"); },
  }; } };
  await assert.rejects(run(["."], "", { stdin, stdout: { async write() { throw 0; } } }), error => error === 0);
});

test("help observes the configured stdout bound", async () => {
  const result = await run(["--help"], "", {}, { limits: { maxOutputBytes: 8 } });
  assert.equal(result.status, 1); assert.equal(result.stdout, ""); assert.match(result.stderr, /maxOutputBytes/u);
});

test("prototype names cannot be admitted as flags or limits", async () => {
  for (const name of ["toString", "constructor", "__proto__"]) {
    const result = await run([`--${name}`]);
    assert.equal(result.status, 1); assert.ok(result.stderr.startsWith(`Error: unknown flag: --${name}\n`));
    assert.throws(() => createMikeYqCommand({ limits: { [name]: 1 } }), /invalid yq limit/u);
  }
});

test("document quota spans all input files in eval mode", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/first", Buffer.from("1\n")); await writeFuseFile(fs, "/second", Buffer.from("2\n"));
  const result = await run([".", "/first", "/second"], "", { fs: fs }, { limits: { maxDocuments: 1 } });
  assert.equal(result.status, 1); assert.equal(result.stdout, "1\n"); assert.match(result.stderr, /maxDocuments/u);
});

test("exactly fitting YAML output is not rejected by conservative projection", async () => {
  assert.deepEqual(await run(["."], "a: 1\n", {}, { limits: { maxOutputBytes: 5 } }), { status: 0, stdout: "a: 1\n", stderr: "" });
});

test("recursive merge aliases consume depth budget", async () => {
  const result = await run(["--yaml-fix-merge-anchor-to-spec", ".x"], "&self {<<: *self}", {}, { limits: { maxDepth: 8 } });
  assert.equal(result.status, 1); assert.match(result.stderr, /maxDepth/u);
});

test("JSON node admission precedes recursive library node construction", async context => {
  let called = false;
  const create = Document.prototype.createNode;
  context.mock.method(Document.prototype, "createNode", function (this: Document, ...args: Parameters<typeof create>) { called = true; return create.apply(this, args); });
  const result = await run(["-p=json", "."], "[1,2,3]", {}, { limits: { maxNodes: 2 } });
  assert.equal(result.status, 1); assert.equal(called, false);
});

for (const rename of [true, false]) test(`in-place refuses ancestor substitution with rename=${rename}`, async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/visible"); await mkdirFusePath(fs, "/private");
  await writeFuseFile(fs, "/visible/input", Buffer.from("a: 1\n"));
  await writeFuseFile(fs, "/private/input", Buffer.from("a: 9\n"));
  const native = fs;
  const read = native.read.bind(native);
  let swapped = false;
  context.mock.method(native, "read", async (...args: Parameters<typeof read>) => {
    const bytes = await read(...args);
    if (!swapped && bytes.length === 0) {
      swapped = true;
      await renameFusePath(fs, "/visible", "/old"); await symlinkFusePath(fs, "/private", "/visible");
    }
    return bytes;
  });
  const backend = new Proxy(native, { get(target, key) {
    if (key === "rename" && !rename) return undefined;
    const value: unknown = Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const result = await run(["-i", ".a = 2", "/visible/input"], "", { fs: backend });
  assert.equal(result.status, 1);
  assert.equal(Buffer.from(await readFuseFile(fs, "/private/input")).toString(), "a: 9\n");
  assert.equal(Buffer.from(await readFuseFile(fs, "/old/input")).toString(), "a: 1\n");
});

test("in-place refuses backends without atomic ancestry publication", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from("a: 1\n"));
  const backend = new Proxy(fs, { get(target, key) {
    if (key === "publish") return undefined;
    const value: unknown = Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const result = await run(["-i", ".a = 2", "/input"], "", { fs: backend });
  assert.equal(result.status, 1);
  assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), "a: 1\n");
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => Buffer.from(entry.name).toString("utf8")), ["input"]);
});

test("in-place conditional publication preserves a replaced target", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from("a: 1\n"));
  const native = fs;
  const publish = native.publish!.bind(native);
  native.publish = async (...args: Parameters<typeof publish>) => {
    await renameFusePath(fs, "/input", "/old");
    await writeFuseFile(fs, "/input", Buffer.from("a: 9\n"));
    return publish(...args);
  };
  assert.equal((await run(["-i", ".a = 2", "/input"], "", { fs: fs })).status, 1);
  assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), "a: 9\n");
  assert.equal(Buffer.from(await readFuseFile(fs, "/old")).toString(), "a: 1\n");
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => Buffer.from(entry.name).toString("utf8")).sort(), ["input", "old"]);
});

test("in-place refuses replaced ancestors and cleans retained staging", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/visible/child", { recursive: true });
  await mkdirFusePath(fs, "/private/child", { recursive: true });
  await writeFuseFile(fs, "/visible/child/input", Buffer.from("a: 1\n"));
  await writeFuseFile(fs, "/private/child/input", Buffer.from("a: 9\n"));
  const native = fs;
  const publish = native.publish!.bind(native);
  let refused = 0;
  native.publish = async (...args: Parameters<typeof publish>) => {
    await renameFusePath(fs, "/visible", "/old"); await symlinkFusePath(fs, "/private", "/visible");
    try { return await publish(...args); }
    catch (error) {
      assert.ok(error instanceof FsError);
      assert.equal(error.code, "EAGAIN");
      refused++;
      throw error;
    }
  };
  // Retained cleanup removes only owned staging in the original directory.
  const result = await run(["-i", ".a = 2", "/visible/child/input"], "", { fs: fs });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(refused, 1);
  assert.equal(Buffer.from(await readFuseFile(fs, "/private/child/input")).toString(), "a: 9\n");
  assert.equal(Buffer.from(await readFuseFile(fs, "/old/child/input")).toString(), "a: 1\n");
  assert.deepEqual((await readFuseDirectory(fs, "/private/child")).map(entry => Buffer.from(entry.name).toString("utf8")), ["input"]);
  assert.deepEqual((await readFuseDirectory(fs, "/old/child")).map(entry => Buffer.from(entry.name).toString("utf8")), ["input"]);
  assert.equal((await statFusePath(fs, "/visible", {followFinal:false})).type, "symlink");
});

test("in-place refuses publication after the captured symlink is replaced", async context => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from("a: 1\n"));
  await writeFuseFile(fs, "/other", Buffer.from("a: 9\n"));
  await symlinkFusePath(fs, "/input", "/alias");
  const native = fs;
  const lookup = native.lookup.bind(native);
  let replaced = false;
  context.mock.method(native, "lookup", async (...args: Parameters<typeof lookup>) => {
    const stat = await lookup(...args);
    if (!replaced && Buffer.from(args[1]).toString() === "input") { replaced = true; await removeFusePath(fs, "/alias"); await symlinkFusePath(fs, "/other", "/alias"); }
    return stat;
  });
  const result = await run(["-i", ".a += 1", "/alias"], "", { fs: native });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /EAGAIN/u);
  assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), "a: 1\n");
  assert.equal(Buffer.from(await readFuseFile(fs, "/other")).toString(), "a: 9\n");
});
