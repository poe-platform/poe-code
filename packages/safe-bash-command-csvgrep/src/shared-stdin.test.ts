import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext, InvocationCleanup } from "safe-bash-contracts/command";
import { csvgrep } from "./command.js";
import { nativeSource } from "./test-filesystem.js";

const encoder = new TextEncoder();
async function fixture(chunks: readonly string[], args = ["-cx", "-f-"]) {
  let pulls = 0, closes = 0, iterators = 0, output = "", error = "", releases = 0;
  const cleanups: InvocationCleanup[] = [], checks: number[] = [];
  const controller = new AbortController();
  const iterator = {
    async next() {
      const value = chunks[pulls++];
      return value === undefined ? { done: true as const, value: undefined }
        : { done: false as const, value: encoder.encode(value) };
    },
    async return() {
      closes++;
      return { done: true as const, value: undefined };
    }
  };
  const fs = await nativeSource(["/vfs/data"], async function* () { yield encoder.encode("x\na\nb\n"); });
  const release = fs.release.bind(fs);
  fs.release = async (...args) => { releases++; await release(...args); };
  const context: CommandContext = {
    command: "csvgrep", args, cwd: "/vfs", env: {}, fs, signal: controller.signal,
    stdin: { [Symbol.asyncIterator]() { iterators++; return iterator; } },
    stdout: { async write(bytes) { output += new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes); } },
    stderr: { async write(bytes) { error += new TextDecoder().decode(bytes); } },
    inputBudget: { maxBytes: 1024, check(bytes) { checks.push(bytes); } },
    registerCleanup(cleanup) { cleanups.push(cleanup); }
  };
  return { context, controller, iterator, cleanups, checks,
    state: () => ({ pulls, closes, iterators, output, error, releases }) };
}

// Recorded csvkit 2.2.0 behavior: read header, consume/close match stdin,
// emit the header, then fail when the CSV reader advances the closed stream.
for (const chunks of [["x\na\n"], ["x\n", "a\n"], ["x", "\n", "a", "\n"]]) {
  test(`shared stdin preserves the header and fails with ${chunks.length} chunks`, async () => {
    const f = await fixture(chunks);
    const result = await csvgrep(f.context);
    assert.equal(result.exitCode, 1);
    assert.equal(f.state().output, "x\n");
    assert.equal(f.state().error, "ValueError: I/O operation on closed file.\n");
    assert.equal(result.accounting.inputBytes, 4);
    assert.equal(result.accounting.setEntries, 1);
    assert.equal(result.accounting.retainedBytes, 0);
    assert.equal(f.state().iterators, 1);
    assert.equal(f.state().closes, 1);
    assert.equal(f.state().pulls, chunks.length + 1);
    for (const cleanup of f.cleanups) { await cleanup(); await cleanup(); }
    assert.equal(f.state().closes, 1);
  });
}

test("SDK shared stdin and explicit CSV stdin use the same sequencing", async () => {
  const f = await fixture(["x\na\n"], []);
  const result = await csvgrep(f.context, { columns: "x", file: "-", filePath: "-" });
  assert.equal(result.exitCode, 1);
  assert.equal(f.state().output, "x\n");
  assert.equal(f.state().error, "ValueError: I/O operation on closed file.\n");
  assert.equal(f.state().closes, 1);
});

test("match stdin remains independent of a VFS CSV file", async () => {
  const f = await fixture(["a\n"], ["-cx", "-f-", "data"]);
  const result = await csvgrep(f.context);
  assert.equal(result.exitCode, 0, f.state().error);
  assert.equal(f.state().output, "x\na\n");
  assert.equal(result.accounting.inputBytes, 8);
  assert.equal(f.state().releases, 1);
  assert.equal(f.state().iterators, 1);
});

test("shared stdin charges header and match values to one input budget", async () => {
  const f = await fixture(["x\n", "a\n"]);
  const result = await csvgrep(f.context, undefined, { limits: { inputBytes: 3 } });
  assert.equal(result.exitCode, 1);
  assert.equal(f.state().output, "");
  assert.match(f.state().error, /inputBytes limit exceeded/);
  assert.equal(f.state().closes, 1);
  assert.equal(f.checks.at(-1), 4);
});

test("shared stdin bounds the match set even in the header chunk", async () => {
  const f = await fixture(["x\na\nb\n"]);
  const result = await csvgrep(f.context, undefined, { limits: { setEntries: 1 } });
  assert.equal(result.exitCode, 1);
  assert.equal(f.state().output, "");
  assert.match(f.state().error, /setEntries limit exceeded/);
  assert.equal(f.state().closes, 1);
  assert.equal(result.accounting.setEntries, 1);
});

test("cancellation during match stdin closes the shared producer once", async () => {
  const f = await fixture(["x\n"]);
  const next = f.iterator.next.bind(f.iterator);
  f.iterator.next = async () => {
    if (f.state().pulls === 1) {
      f.controller.abort(new Error("stop matching"));
      return new Promise(() => {});
    }
    return next();
  };
  await assert.rejects(csvgrep(f.context), /stop matching/);
  assert.equal(f.state().closes, 1);
  assert.equal(f.state().output, "");
  for (const cleanup of f.cleanups) await cleanup();
  assert.equal(f.state().closes, 1);
});

for (const [input, args, output] of [
  ["x,y\n", ["-c", "1", "-f", "-"], "x,y\n"],
  ["x,y\na,b\n", ["-c", "1", "-f", "-"], "x,y\n"],
  ["x", ["-cx", "-f-"], "x\n"],
  ["a\na\n", ["-c1", "-H", "-f-"], "a\na\n"],
  ['"x\ny"\na\n', ["-c1", "-f-"], '"x\ny"\n'],
] as const) test(`shared stdin handles EOF, headerless and multiline headers: ${JSON.stringify(input)}`, async () => {
  const f = await fixture([input], [...args]);
  const result = await csvgrep(f.context);
  assert.equal(result.exitCode, 1);
  assert.equal(f.state().output, output);
  assert.equal(f.state().error, "ValueError: I/O operation on closed file.\n");
  assert.equal(f.state().closes, 1);
});

// Recorded csvkit 2.2.0 behavior: absent rows succeed even when -f - shares stdin.
for (const headerless of [false, true]) for (const addBom of [false, true]) {
  test(`empty shared stdin succeeds: headerless=${headerless}, BOM=${addBom}`, async () => {
    for (const sdk of [false, true]) {
      const chunks = sdk ? [] : [""];
      const f = await fixture(chunks, ["-c1", "-f-", ...(headerless ? ["-H"] : []),
        ...(addBom ? ["--add-bom"] : [])]);
      const result = await csvgrep(f.context, sdk ? {
        columns: "1", file: "-", filePath: "-", headerless, addBom
      } : undefined);
      assert.equal(result.exitCode, 0, f.state().error);
      assert.equal(f.state().output, `${addBom ? "\ufeff" : ""}\n`);
      assert.equal(f.state().error, "");
      assert.equal(result.accounting.inputBytes, 0);
      assert.equal(result.accounting.outputBytes, addBom ? 4 : 1);
      assert.equal(result.accounting.setEntries, 0);
      assert.equal(result.accounting.retainedBytes, 0);
      assert.equal(f.state().iterators, 1);
      assert.equal(f.state().pulls, chunks.length + 1);
      assert.equal(f.state().closes, 1);
      for (const cleanup of f.cleanups) { await cleanup(); await cleanup(); }
      assert.equal(f.state().closes, 1);
      assert.equal(f.state().pulls, chunks.length + 1);
    }
  });
}

for (const [args, output] of [
  [["-cx", "-ra", "-f-"], "x\na\n"],
  [["-n", "-f-"], "  1: x\n"],
] as const) test(`unused match stdin does not close CSV input early: ${args.join(" ")}`, async () => {
  const f = await fixture(["x\na\n"], [...args]);
  const result = await csvgrep(f.context);
  assert.equal(result.exitCode, 0);
  assert.equal(f.state().output, output);
  assert.equal(result.accounting.setEntries, 0);
});
