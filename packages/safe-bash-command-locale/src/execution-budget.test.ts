import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments, type CommandContext } from "safe-bash-contracts";
import { createLocaleCommand } from "./index.js";

function fixture(args: string[], overrides: Partial<CommandContext> = {}) {
  const output = { stdout: "", stderr: "" };
  const context: CommandContext = {
    command: "locale", args: createCommandArguments(args).args, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: createBytePipe().readable,
    stdout: { async write(bytes) { output.stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { output.stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
    ...overrides,
  };
  return { context, output };
}

test("locale propagates the owning budget reason before doing work or writing", async () => {
  const sentinel = { budget: "exhausted" };
  const { context, output } = fixture(["charmap"], { checkBudget() { throw sentinel; } });
  await assert.rejects(async () => createLocaleCommand().execute(context), reason => reason === sentinel);
  assert.deepEqual(output, { stdout: "", stderr: "" });
});

test("locale checks each argument and operand without changing valid output", async () => {
  let checks = 0;
  let lastReadCheck = -1;
  let reads = 0;
  const { context, output } = fixture(["-k", "charmap", "decimal_point", "charmap"], {
    checkBudget() { checks++; },
  });
  const args = new Proxy(context.args, {
    get(target, key, receiver) {
      if (typeof key === "string" && Number.isInteger(Number(key))) {
        assert.ok(checks > lastReadCheck, "argument/operand read without a budget checkpoint");
        lastReadCheck = checks;
        reads++;
      }
      return Reflect.get(target, key, receiver);
    },
  });
  assert.deepEqual(await createLocaleCommand().execute({ ...context, args }), { exitCode: 0 });
  assert.ok(reads >= 8, "both option and operand scans were observed");
  assert.deepEqual(output, { stdout: 'charmap="UTF-8"\ndecimal_point="."\ncharmap="UTF-8"\n', stderr: "" });
});

test("locale checks each configured profile during lookup and listing", async () => {
  let checks = 0;
  let lastReadCheck = -1;
  let reads = 0;
  const locales = new Proxy(["custom1", "custom2", "C.UTF-8"], {
    get(target, key, receiver) {
      if (typeof key === "string" && Number.isInteger(Number(key))) {
        assert.ok(checks > lastReadCheck, "profile read without a budget checkpoint");
        lastReadCheck = checks;
        reads++;
      }
      return Reflect.get(target, key, receiver);
    },
  });
  const { context, output } = fixture(["-a"], { checkBudget() { checks++; } });
  assert.deepEqual(await createLocaleCommand({ locales }).execute(context), { exitCode: 0 });
  assert.ok(reads > locales.length);
  assert.deepEqual(output, { stdout: "custom1\ncustom2\nC.UTF-8\n", stderr: "" });
});

for (const text of ["x".repeat(4096), "😀".repeat(2048)]) {
  test(`locale checkpoints the finite argument-byte scan for ${text.codePointAt(0)}`, async t => {
    let reads = 0;
    let maxReads = 0;
    let checks = 0;
    const original = String.prototype.codePointAt;
    t.after(() => { String.prototype.codePointAt = original; });
    String.prototype.codePointAt = function (this: string, index: number) {
      if (this === text) reads++;
      return original.call(this, index);
    };
    const { context } = fixture(["-a", text], { checkBudget() {
      maxReads = Math.max(maxReads, reads);
      reads = 0;
      checks++;
    } });
    await createLocaleCommand({ limits: { maxArgumentBytes: 10000 } }).execute(context);
    assert.ok(checks > 1);
    assert.ok(maxReads > 0 && maxReads <= 1024, `uninterrupted character reads: ${maxReads}`);
  });
}

test("locale checkpoints long short-option groups", async () => {
  const counts: number[] = [];
  for (const length of [1, 4096]) {
    let checks = 0;
    const { context, output } = fixture(["-" + "k".repeat(length), "charmap"], { checkBudget() { checks++; } });
    await createLocaleCommand().execute(context);
    assert.equal(output.stdout, 'charmap="UTF-8"\n');
    counts.push(checks);
  }
  assert.ok(counts[1]! >= counts[0]! + 3, "long option scan needs intermediate checkpoints");
});

test("locale checkpoints long profile comparisons and encoding detection", async t => {
  const name = "x".repeat(4096) + "uTf-8";
  let reads = 0;
  let maxReads = 0;
  const original = String.prototype.charCodeAt;
  t.after(() => { String.prototype.charCodeAt = original; });
  String.prototype.charCodeAt = function (this: string, index: number) {
    if (this.length === name.length) reads++;
    return original.call(this, index);
  };
  const { context, output } = fixture(["charmap"], {
    env: { LANG: name },
    checkBudget() { maxReads = Math.max(maxReads, reads); reads = 0; },
  });
  await createLocaleCommand({ locales: [name.slice(0, -1) + "7", name] }).execute(context);
  assert.equal(output.stdout, "UTF-8\n");
  assert.ok(maxReads > 0 && maxReads <= 4096, `uninterrupted profile reads: ${maxReads}`);
});

for (const kind of ["locales", "verbose", "charmaps", "environment", "diagnostic"] as const) {
  test(`locale checkpoints bounded ${kind} output without splitting Unicode`, async t => {
    const name = "x".repeat(1023) + "😀\\\"$`é".repeat(600);
    let checks = 0;
    let encodedSinceCheck = 0;
    let maximum = 0;
    const original = TextEncoder.prototype.encodeInto;
    t.after(() => { TextEncoder.prototype.encodeInto = original; });
    TextEncoder.prototype.encodeInto = function (this: TextEncoder, text: string, bytes: Uint8Array) {
      encodedSinceCheck += text.length;
      return original.call(this, text, bytes);
    };
    const args = kind === "locales" ? ["-a"] : kind === "verbose" ? ["-av"] : kind === "charmaps" ? ["-m"] : kind === "diagnostic" ? [name] : [];
    const options = { locales: ["C.UTF-8", name], charmaps: [name] };
    const env = kind === "environment" ? { LANG: name } : {};
    const expected = fixture(args, { env });
    await createLocaleCommand(options).execute(expected.context);
    encodedSinceCheck = 0;
    const actual = fixture(args, { env, checkBudget() {
      checks++;
      maximum = Math.max(maximum, encodedSinceCheck);
      encodedSinceCheck = 0;
    } });
    await createLocaleCommand(options).execute(actual.context);
    assert.deepEqual(actual.output, expected.output);
    assert.ok(!actual.output.stdout.includes("�") && !actual.output.stderr.includes("�"));
    assert.ok(checks > 1);
    assert.ok(maximum > 0 && maximum <= 1024, `uninterrupted encoding: ${maximum}`);
  });
}

test("locale rechecks the budget after an awaited sink write", async () => {
  const sentinel = new Error("budget exhausted while writing");
  let start!: () => void;
  let release!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const pending = new Promise<void>(resolve => { release = resolve; });
  let expired = false;
  let writes = 0;
  const { context } = fixture(["-m"], {
    checkBudget() { if (expired) throw sentinel; },
    stdout: { write() { writes++; start(); return pending; } },
  });
  const execution = createLocaleCommand({ charmaps: ["x".repeat(4096)] }).execute(context);
  const checked = assert.rejects(async () => execution, reason => reason === sentinel);
  await started;
  assert.equal(writes, 1);
  expired = true;
  release();
  await checked;
  assert.equal(writes, 1);
});

test("locale resolves long profile encodings once for repeated operands", async t => {
  const name = "x".repeat(2048) + "UTF8";
  const original = String.prototype.charCodeAt;
  let reads = 0;
  t.after(() => { String.prototype.charCodeAt = original; });
  String.prototype.charCodeAt = function (this: string, index: number) {
    if (this === name) reads++;
    return original.call(this, index);
  };
  const counts: number[] = [];
  for (const count of [1, 8]) {
    reads = 0;
    const { context, output } = fixture(Array<string>(count).fill("charmap"), { env: { LANG: name }, checkBudget() {} });
    await createLocaleCommand({ locales: [name] }).execute(context);
    assert.equal(output.stdout, "UTF-8\n".repeat(count));
    counts.push(reads);
  }
  assert.equal(counts[1], counts[0], "profile scans must not multiply with the operand count");
});
