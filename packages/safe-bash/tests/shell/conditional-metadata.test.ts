import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirFusePath, setattrFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { evaluateConditional, type ConditionalExpression } from "../../src/shell/conditional.js";
import { setup } from "./helpers.js";

for (const depth of [0, 16, 64]) {
  test(`compound file tests walk a stable path once at depth ${depth}`, async context => {
    const { fs, shell } = setup();
    context.after(() => shell.dispose());
    const directory = "/d".repeat(depth);
    if (directory) await mkdirFusePath(fs, directory, { recursive: true });
    const path = `${directory}/file`;
    await writeFuseFile(fs, path, new Uint8Array([1]));
    const lookup = context.mock.method(fs, "lookup");
    const forget = context.mock.method(fs, "forget");
    const run = (expression: string) => shell.exec(`for i in 1 2 3; do [[ ${expression} ]]; done; say "$i $?"`);
    const single = await run(`-f ${path}`);
    assert.equal(lookup.mock.callCount(), 3 * (depth + 1));
    const lookups = lookup.mock.callCount(), forgets = forget.mock.callCount();
    lookup.mock.resetCalls();
    forget.mock.resetCalls();
    const compound = await run(`-e ${path} && -f ${path} && -s ${path}`);
    assert.equal(compound.stdout, "3 0\n");
    assert.equal(compound.stderr, "");
    assert.equal(compound.exitCode, single.exitCode);
    assert.equal(lookup.mock.callCount(), lookups);
    assert.equal(forget.mock.callCount(), forgets);
  });
}

test("conditional metadata is fresh after substitutions and between commands", async context => {
  const { fs, shell } = setup();
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/file", new Uint8Array([1]));
  const changed = await shell.exec('[[ -s /file && ! -s "$( : >/file; say /file )" ]]');
  assert.equal(changed.stderr, "");
  assert.equal(changed.exitCode, 0);
  const created = await shell.exec('[[ ! -e /new && -f "$( : >/new; say /new )" ]]');
  assert.equal(created.stderr, "");
  assert.equal(created.exitCode, 0);
  const lookup = context.mock.method(fs, "lookup");
  const separate = await shell.exec('[[ -e /file && -f /file ]]; [[ -e /file && -f /file ]]');
  assert.equal(separate.stderr, "");
  assert.equal(separate.exitCode, 0);
  assert.equal(lookup.mock.callCount(), 2);
});

test("conditional metadata distinguishes paths, followed links and dangling links", async context => {
  const { fs, shell } = setup();
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/file", new Uint8Array([1]));
  await writeFuseFile(fs, "/empty", new Uint8Array());
  await symlinkFusePath(fs, "/file", "/link");
  await symlinkFusePath(fs, "/missing", "/dangling");
  const result = await shell.exec('[[ -e /file && ! -s /empty && -L /link && -f /link && -s /link && -L /dangling && ! -e /dangling && -h /dangling ]]');
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

test("conditional metadata preserves short circuiting and negative results", async context => {
  const { fs, shell } = setup();
  context.after(() => shell.dispose());
  const lookup = context.mock.method(fs, "lookup");
  const result = await shell.exec('[[ ! -e /missing && ! -f /missing && ( yes || -e /skipped ) && ! ( "" && -e "$(say /also-skipped)" ) ]]');
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.equal(lookup.mock.callCount(), 1);
});

test("providers without metadata revisions fetch each predicate afresh", async context => {
  const fs = createMemoryFuseFileSystem();
  const untracked = new Proxy(fs, { get(target, key) { return key === "metadataRevision" ? undefined : Reflect.get(target, key); } });
  const { shell } = setup({ fs: untracked });
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/file", new Uint8Array([1]));
  const lookup = context.mock.method(fs, "lookup");
  const result = await shell.exec('[[ -e /file && -f /file && -s /file ]]');
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.equal(lookup.mock.callCount(), 3);
});

test("conditional metadata observes host writes during tracing", async context => {
  const { fs, shell } = setup();
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/file", new Uint8Array([1]));
  let traces = 0;
  const result = await shell.exec('set -x; [[ -s /file && ! -s /file ]]', { stderr: { async write() {
    if (++traces === 2) await writeFuseFile(fs, "/file", new Uint8Array());
  } } });
  assert.equal(result.exitCode, 0);
  assert.equal(traces, 2);
});

test("metadata changed during a path walk is not retained", async context => {
  const { fs, shell } = setup();
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/file", new Uint8Array([1]));
  const lookup = fs.lookup.bind(fs);
  let changed = false;
  context.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    if (!changed) {
      changed = true;
      await setattrFusePath(fs, "/file", { size: 0n });
    }
    return entry;
  });
  const result = await shell.exec('[[ -s /file && ! -s /file ]]');
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

test("reused conditional metadata does not swallow cancellation", async context => {
  const { fs, shell } = setup();
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/file", new Uint8Array([1]));
  const controller = new AbortController();
  const reason = new Error("stop conditional");
  let traces = 0;
  await assert.rejects(shell.exec('set -x; [[ -e /file && -f /file ]]', {
    signal: controller.signal,
    stderr: { async write() { if (++traces === 2) controller.abort(reason); } },
  }), error => error === reason);
});

test("virtual descriptor metadata is fetched even when the filesystem is unchanged", async context => {
  const fs = createMemoryFuseFileSystem();
  context.after(() => fs.destroy());
  const signal = new AbortController().signal;
  const leaf: ConditionalExpression = {
    kind: "unary", operator: "-s",
    operand: { parts: [{ kind: "text", value: "/dev/fd/3", quoted: false }], offset: 0 },
  };
  let reads = 0;
  const result = await evaluateConditional({ kind: "and", left: leaf, right: { kind: "not", operand: leaf } }, {
    fs, cwd: "/", signal, locale: "C",
    work: { remaining: 100, signal, exhausted: () => assert.fail("work exhausted") },
    shellPredicates: { descriptorStat: async () => ({ type: "file", size: BigInt(1 - reads++) }) },
    expand: async () => "/dev/fd/3",
    arithmetic: () => assert.fail("unexpected arithmetic"),
    present: () => assert.fail("unexpected variable lookup"),
    option: () => assert.fail("unexpected option lookup"),
    reference: () => assert.fail("unexpected reference lookup"),
  });
  assert.equal(result, 0);
  assert.equal(reads, 2);
});
