import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { RegexSession } from "safe-bash-regex-engine/execution/portable";
import { createGrepCommand } from "./index.js";

test("consumed batches release payloads before reading more input and reuse their rows", async t => {
  const calls = t.mock.method(RegexSession.prototype, "runSync");
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const encoder = new TextEncoder();
  let stdout = "";
  const retiredLengths: number[] = [];
  const result = await createGrepCommand().execute({
    command: "grep", args: ["-Fnb", "a"], cwd: "/", env: {}, fs,
    stdin: (async function* () {
      yield encoder.encode("aa\nab\nac\n");
      const first = calls.mock.calls.at(-1)!.arguments[1];
      assert.equal(first.length, 3);
      for (const row of first) {
        retiredLengths.push(Reflect.get(row, "chunk").byteLength, row.bytes.byteLength);
      }
      yield encoder.encode("ad\n");
      assert.ok(calls.mock.calls.at(-1)!.arguments[1][0] === first[0]);
      yield encoder.encode("ae\naf\nag\na");
      const grown = calls.mock.calls.at(-1)!.arguments[1];
      assert.equal(grown.length, first.length);
      for (let index = 0; index < first.length; index++) {
        assert.ok(grown[index] === first[index]);
        retiredLengths.push(first[index]!.bytes.byteLength);
      }
      yield encoder.encode("h\nai\n");
      for (const row of first) retiredLengths.push(row.bytes.byteLength);
    })(),
    stdout: { async write(bytes) {
      const saved = bytes.slice();
      await Promise.resolve();
      assert.deepEqual(bytes, saved, "output must remain valid until the sink completes");
      stdout += new TextDecoder().decode(bytes);
    } },
    stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
    signal: new AbortController().signal,
  });
  assert.deepEqual(result, { exitCode: 0 });
  for (const length of retiredLengths) assert.equal(length, 0, "consumed rows must release input and cached byte views");
  assert.equal(stdout, "1:0:aa\n2:3:ab\n3:6:ac\n4:9:ad\n5:12:ae\n6:15:af\n7:18:ag\n8:21:ah\n9:24:ai\n");
});

test("dense batches release all rows without revisiting them for tiny fragments", async t => {
  const calls = t.mock.method(RegexSession.prototype, "runSync");
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  let stdout = "";
  const retiredLengths: number[] = [];
  let fragmentResets = -1;
  const result = await createGrepCommand().execute({
    command: "grep", args: ["-Fc", "a"], cwd: "/", env: {}, fs,
    stdin: (async function* () {
      yield new TextEncoder().encode("a\n".repeat(129));
      const rows = calls.mock.calls.find(call => call.arguments[1].length === 128)!.arguments[1];
      assert.equal(rows.length, 128);
      for (const row of rows) retiredLengths.push(Reflect.get(row, "chunk").byteLength, row.bytes.byteLength);
      const resets = t.mock.method(Object.getPrototypeOf(rows[0]), "reset");
      for (let index = 0; index < 32; index++) yield new Uint8Array([98]);
      fragmentResets = resets.mock.callCount();
    })(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
    signal: new AbortController().signal,
  });
  assert.deepEqual(result, { exitCode: 0 });
  for (const length of retiredLengths) assert.equal(length, 0, "the last short batch must also release earlier rows");
  assert.equal(fragmentResets, 0, "fragments have not used any pooled rows");
  assert.equal(stdout, "129\n");
});

test("before-context bytes survive releasing and reusing their original rows", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  let stdout = "";
  const result = await createGrepCommand().execute({
    command: "grep", args: ["-Fnb", "-B1", "hit"], cwd: "/", env: {}, fs,
    stdin: (async function* () {
      for (const text of ["left\n", "hit\n", "right\n", "hit"]) yield new TextEncoder().encode(text);
    })(),
    stdout: { async write(bytes) { await Promise.resolve(); stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
    signal: new AbortController().signal,
  });
  assert.deepEqual(result, { exitCode: 0 });
  assert.equal(stdout, "1-0-left\n2:5:hit\n3-9-right\n4:15:hit\n");
});
