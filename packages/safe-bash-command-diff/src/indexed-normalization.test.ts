import { storageBudget } from "./storage.test-support.js";
import { writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileHandle } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import { type FuseFileSystem, createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { Budget } from "safe-bash-diff-engine/shared";
import { IndexedDocument } from "safe-bash-diff-engine/document";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createDiffCommand } from "./index.js";
import { createBufferedDiffCommand } from "./helpers.test-support.js";
import { comparisonSource } from "./indexed-normalization.js";
import { flags } from "./diff-options.js";

for (const option of ["-i", "-E"]) for (const failure of ["cancel", "work"]) test(`normalization emits bounded chunks without replay storage: ${option} ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const controller = new AbortController();
  const budget = new Budget({
    command: "diff", args: [], cwd: "/", env: {}, fs,
    signal: controller.signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} },
  }, { maxWork: failure === "work" ? 65536 + 16384 + 4096 : 1_000_000 });
  t.after(() => budget.close());
  const document = new IndexedDocument(budget);
  t.after(() => document.close());
  await document.load(toByteSource("A\t".repeat(32768)));
  const remaining = budget.remainingWork;
  let read = 0;
  const range = document.range;
  t.mock.method(document, "range", async function* (start: number, end: number) {
    for await (const bytes of range.call(document, start, end)) { read += bytes.length; yield bytes; }
  });
  t.mock.method(PagedStorage.prototype, "append", async () => assert.fail("unneeded normalization replay storage"));
  const source = comparisonSource(document, flags([option, "left", "right"]), true)[Symbol.asyncIterator]();
  const first = await source.next();
  assert.equal(first.done, false);
  assert.ok(first.value!.length > 0 && first.value!.length <= 16384);
  assert.ok(read < document.size, "normalization must respect downstream backpressure within a long line");
  assert.equal(new TextDecoder().decode(first.value!), (option === "-i" ? "a\t" : "A       ").repeat(option === "-i" ? 2048 : 512));
  assert.equal(remaining - budget.remainingWork, read + first.value!.length);
  const reason = new Error("stop normalization");
  if (failure === "cancel") controller.abort(reason);
  await assert.rejects(source.next(), failure === "cancel" ? error => error === reason : /work limit exceeded/u);
});

for (const [flags, left, right] of [
  [["--strip-trailing-cr"], "binary\r\n\0", "binary\n\0"],
  [["-i"], "Same\nOLD\n", "same\nnew\n"],
  [["-b"], "first\na   b\nlast\n", "first\na b\nLAST\n"],
  [["-w"], "a b\nOLD\n", "ab\nNEW\n"],
  [["--ignore-trailing-space"], "same   \nOLD\n", "same\nNEW\n"],
  [["-E"], "a\tb\nOLD\n", "a       b\nNEW\n"],
  [["--strip-trailing-cr"], "same\r\nold\r\n", "same\nnew\n"],
  [["-w"], " \t", "\n"],
  [["-i"], "A", "a\n"],
  [["-i", "-E", "-b"], "É\tA   B\nOLD\n", "É       a b\nnew\n"],
] as const) test(`indexed normalization preserves bytes: ${flags} ${JSON.stringify(left)}`, async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/left", new TextEncoder().encode(left));
  await writeFuseFile(fs, "/right", new TextEncoder().encode(right));
  const run = async (reference: boolean, format: string[]) => {
    let stdout = "", stderr = "";
    const result = await (reference ? createBufferedDiffCommand : createDiffCommand)().execute({
      command: "diff", args: [...flags, ...format, ...(reference ? ["-I", "^NEVER$"] : []), "/left", "/right"],
      cwd: "/", env: {}, fs: fs, stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  };
  for (const format of [[], ["-q"], ["-u"], ["-c"], ["-n"], ["-D", "FLAG"], ["-u", "-t", "-T", "--color=always"], ["-c", "--color=always"], ["-e"], ["-y", "-W", "21"], ["-y", "-t", "--color=always"], ["-y", "--left-column"], ["-y", "--suppress-common-lines"]]) {
    const expected = await run(true, format);
    const mock = t.mock.method(Budget.prototype, "readDiff", async () => assert.fail("whole document loader"));
    try { assert.deepEqual(await run(false, format), expected, format.join(" ")); }
    finally { mock.mock.restore(); }
  }
});

for (const [flags, left, right] of [
  [["-i"], "A\nB\n", "a\nb\n"],
  [["-D", "FLAG"], "same\n", "same\n"],
] as const) test(`indexed comparison preserves line quotas for equivalent inputs: ${flags}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/left", new TextEncoder().encode(left));
  await writeFuseFile(fs, "/right", new TextEncoder().encode(right));
  let stdout = "", stderr = "";
  const result = await createDiffCommand({ maxLines: 1 }).execute({
    command: "diff", args: [...flags, "/left", "/right"], cwd: "/", env: {}, fs: fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 2);
  assert.equal(stdout, "");
  assert.match(stderr, /line limit exceeded/u);
});

for (const flags of [["-aq"], ["-q", "-D", "FLAG"], ["-qy"]]) test(`brief line quotas match the buffered path: ${flags}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/left", new TextEncoder().encode("same\n"));
  await writeFuseFile(fs, "/right", new TextEncoder().encode("same\n"));
  const run = async (reference: boolean) => {
    let stdout = "", stderr = "";
    const result = await (reference ? createBufferedDiffCommand : createDiffCommand)({ maxLines: 1 }).execute({
      command: "diff", args: [...flags, ...(reference ? ["-I", "^NEVER$"] : []), "/left", "/right"],
      cwd: "/", env: {}, fs: fs, stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  };
  assert.deepEqual(await run(false), await run(true));
});

for (const failure of ["none", "write", "cancel"] as const) test(`long trailing whitespace uses caller-backed normalization: ${failure}`, async t => {
  storageBudget(t, 16);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/right", new TextEncoder().encode("A\nnew\n"));
  const controller = new AbortController(), reason = new Error("normalization storage failed");
  let opened = 0, closed = 0, writes = 0, peak = 0, outstanding = 0, inputBytes = 0;
  const core = fs;
  const anonymous = new Map<FuseFileHandle, number>();
  const view: FuseFileSystem = {
    ...core,
    async createAnonymous(...args) {
      const entry = await core.createAnonymous!(...args);
      anonymous.set(entry.fh, ++opened); return entry;
    },
    async write(...args) {
      assert.ok(args[3].byteLength <= 16384);
      outstanding += args[3].byteLength; peak = Math.max(peak, outstanding); writes++;
      try {
        if (anonymous.get(args[1]) === 2 && failure === "write") throw reason;
        if (anonymous.get(args[1]) === 2 && failure === "cancel") controller.abort(reason);
        return await core.write!(...args);
      } finally { outstanding -= args[3].byteLength; }
    },
    async release(...args) {
      if (anonymous.delete(args[1])) closed++;
      return core.release(...args);
    },
  };
  t.mock.method(Budget.prototype, "read", async () => assert.fail("whole stdin loader"));
  t.mock.method(Budget.prototype, "readDiff", async () => assert.fail("whole document loader"));
  let stdout = "", stderr = "";
  const execute = async () => createDiffCommand().execute({
    command: "diff", args: ["--ignore-trailing-space", "-", "/right"], cwd: "/", env: {}, fs: view,
    signal: controller.signal,
    inputBudget: { maxBytes: Infinity, check(total) { inputBytes = total; } },
    stdin: (async function* () {
      yield new Uint8Array([65]);
      const chunk = new Uint8Array(16384);
      for (let index = 0; index < 32; index++) { chunk.fill(32); yield chunk; }
      chunk.fill(0);
      yield new TextEncoder().encode("\nold\n");
    })(),
    stdout: { async write(bytes) { assert.ok(bytes.length <= 16384); await new Promise(resolve => setImmediate(resolve)); stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  if (failure === "cancel") await assert.rejects(execute(), error => error === reason);
  else assert.equal((await execute()).exitCode, failure === "none" ? 1 : 2, stderr);
  assert.ok(opened >= 2, "both the original and normalized line must spill through caller storage");
  assert.equal(closed, opened); assert.equal(outstanding, 0); assert.equal(peak, 16384);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["right"]);
  if (failure !== "none") assert.equal(stdout, "");
  else {
    assert.equal(stdout, "2c2\n< old\n---\n> new\n");
    assert.equal(inputBytes, 1 + 32 * 16384 + 5 + 6);
    assert.ok(writes > 32);
  }
});

for (const invalid of [false, true]) test(`normalization respects split UTF-8 and paired byte fallback: invalid=${invalid}`, async t => {
  const fs = createMemoryFuseFileSystem();
  const left = new Uint8Array([0xc3, 0xa9, 9, 65, 13, 10]);
  const right = invalid ? new Uint8Array([0xff, 9, 97, 10]) : new Uint8Array([0xc3, 0xa9, 32, 97, 10]);
  await writeFuseFile(fs, "/left", left); await writeFuseFile(fs, "/right", right);
  const run = async (reference: boolean) => {
    const output: Uint8Array[] = [];
    const result = await (reference ? createBufferedDiffCommand : createDiffCommand)().execute({
      command: "diff", args: ["-i", "-b", "-E", "--strip-trailing-cr", "-u", "-t", ...(reference ? ["-I", "^NEVER$"] : []), "-", "/right"],
      cwd: "/", env: {}, fs: fs, signal: new AbortController().signal,
      stdin: (async function* () { for (const byte of left) yield new Uint8Array([byte]); })(),
      stdout: { async write(bytes) { output.push(bytes.slice()); } }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
    });
    return { ...result, output: Buffer.concat(output) };
  };
  const expected = await run(true);
  t.mock.method(Budget.prototype, "read", async () => assert.fail("whole stdin loader"));
  t.mock.method(Budget.prototype, "readDiff", async () => assert.fail("whole document loader"));
  assert.deepEqual(await run(false), expected);
});

for (const invalid of [false, true]) test(`normalization and display cross a UTF-8 page boundary: invalid=${invalid}`, async t => {
  const fs = createMemoryFuseFileSystem();
  const prefix = "a".repeat(16383) + "😀";
  await writeFuseFile(fs, "/left", new TextEncoder().encode(prefix + "\tA\nold\n"));
  const body = new TextEncoder().encode(prefix + "        a\nnew\n");
  await writeFuseFile(fs, "/right", invalid ? new Uint8Array([...body, 255]) : body);
  const run = async (reference: boolean) => {
    const chunks: Uint8Array[] = [];
    const result = await (reference ? createBufferedDiffCommand : createDiffCommand)().execute({
      command: "diff", args: ["-i", "-E", "-u", "-t", ...(reference ? ["-I", "^NEVER$"] : []), "/left", "/right"],
      cwd: "/", env: {}, fs: fs, stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { assert.ok(bytes.length <= 16384); chunks.push(bytes.slice()); } },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
    });
    return { ...result, output: Buffer.concat(chunks) };
  };
  const expected = await run(true);
  t.mock.method(Budget.prototype, "readDiff", async () => assert.fail("whole document loader"));
  assert.deepEqual(await run(false), expected);
});
