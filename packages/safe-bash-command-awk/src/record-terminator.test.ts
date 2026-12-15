import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts";
import { Budget } from "safe-bash-io-engine/commands/text-programs/shared";
import { Reader } from "./awk-reader.js";
import { AwkRetention } from "./awk-retention.js";

function reader(chunks: string[], capacity = 4096) {
  const context: CommandContext = {
    command: "awk", args: [], argumentValues: createCommandArguments([]),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write() {} }, stderr: { async write() {} }, signal: new AbortController().signal,
  };
  const retention = new AwkRetention(capacity);
  const source = { async *[Symbol.asyncIterator]() { for (const chunk of chunks) yield new TextEncoder().encode(chunk); } };
  return { input: new Reader(source, new Budget(context, {}), retention), retention };
}

for (const [separator, chunks, expected] of [
  ["\n", ["on", "e\ntwo", "\nlast"], [["one", "\n"], ["two", "\n"], ["last", ""]]],
  ["[,:]+", ["one,", ",two:", "last"], [["one", ",,"], ["two", ":"], ["last", ""]]],
  ["", ["\n\non", "e\n", "\n\n", "two\n"], [["one", "\n\n\n"], ["two", "\n"]]],
] as const) test(`RT across chunks for RS=${JSON.stringify(separator)}`, async () => {
  const { input, retention } = reader([...chunks]);
  const actual: [string, string][] = [];
  for (;;) {
    const record = await input.read(separator);
    if (record === undefined) break;
    actual.push([record, input.terminator]);
  }
  assert.deepEqual(actual, expected);
  await input.close();
  assert.equal(retention.retainedBytes, 0);
});

for (const mode of ["readSync", "readSliceSync"] as const) test(`RT follows ${mode} fast paths`, async () => {
  // A long first chunk activates cached line ends as well as direct byte scans.
  const prefix = "x".repeat(300);
  const { input, retention } = reader([prefix + "\nsecond\nlast"]);
  assert.equal(await input.read("\n"), prefix);
  if (mode === "readSync") assert.equal(await input.readSync("\n"), "second");
  else {
    const slice = { source: "", start: 0, end: 0 };
    assert.equal(input.readSliceSync("\n", slice), true);
    assert.equal(slice.source.slice(slice.start, slice.end), "second");
  }
  assert.equal(input.terminator, "\n");
  assert.equal(await input.read("\n"), "last");
  assert.equal(input.terminator, "");
  await input.close();
  assert.equal(retention.retainedBytes, 0);
});

test("RT remains charged after its input block is consumed and releases on close", async () => {
  const { input, retention } = reader(["x" + ":".repeat(20)]);
  assert.equal(await input.read(":+"), "x");
  assert.equal(retention.retainedBytes, 20);
  assert.equal(input.terminator, ":".repeat(20));
  await input.close();
  assert.equal(retention.retainedBytes, 0);
});

test("regex records release input before a producer exceeds the retention budget", async () => {
  const { input, retention } = reader(Array.from({ length: 100 }, () => "record::"), 32);
  for (let index = 0; index < 100; index++) {
    assert.equal(await input.read("::"), "record");
    assert.equal(input.terminator, "::");
    assert.equal(input.ended, false);
    assert.equal(retention.retainedBytes, 2);
  }
  assert.equal(await input.read("::"), undefined);
  await input.close();
  assert.equal(retention.retainedBytes, 0);
});

test("RT allocation respects the retained text limit and cleans up on failure", async () => {
  const { input, retention } = reader(["x::::"], 6);
  await assert.rejects(input.read(":+"), /retained text limit exceeded/);
  await input.close();
  assert.equal(retention.retainedBytes, 0);
});
