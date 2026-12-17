import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, type ByteSink } from "safe-bash-contracts";
import { createMikeYqCommand, type MikeYqOptions } from "./mike.js";

function run(value: unknown, options: MikeYqOptions = {}, stdout?: ByteSink, signal = new AbortController().signal) {
  const chunks: Uint8Array[] = [], errors: string[] = [];
  const result = Promise.resolve(createMikeYqCommand(options).execute({
    command: "yq", ...createCommandArguments(["-p=json", "-o=shell", ".", "-"]),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), signal,
    stdin: { async *[Symbol.asyncIterator]() { yield new TextEncoder().encode(JSON.stringify(value)); } },
    stdout: stdout ?? { async write(bytes) { assert.ok(bytes.length <= 16384); chunks.push(bytes.slice()); } },
    stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
  }));
  return { result, chunks, errors };
}

for (const character of ["a", "'"]) test(`encodes a 4 MiB ${character} value without whole-value arrays`, async t => {
  const from = Array.from, split = String.prototype.split;
  t.mock.method(Array, "from", (...args: Parameters<typeof Array.from>) => {
    assert.ok(typeof args[0] !== "string" || args[0].length <= 8192, "must not materialize every character");
    return Reflect.apply(from, Array, args);
  });
  t.mock.method(String.prototype, "split", function(this: string, ...args: [separator: string | RegExp, limit?: number]) {
    assert.ok(args[0] !== "'" || this.length <= 8192, "must not materialize every apostrophe");
    return Reflect.apply(split, this, args);
  });
  const text = character.repeat(4 * 1024 * 1024);
  const { result, chunks } = run({ VALUE: text });
  assert.equal((await result).exitCode, 0);
  assert.equal(Buffer.concat(chunks).toString(), character === "a" ? `VALUE=${text}\n` : `VALUE='${"'\\''".repeat(text.length)}'\n`);
});

test("preserves shell quoting, flattened keys, and the ASCII allowlist", async () => {
  const values: Record<string, unknown> = { empty: "", nil: null, nested: { value: true }, number: 42 };
  let expected = "empty=''\nnil=''\nnested_value=true\nnumber=42\n";
  const safe = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_./-";
  for (let code = 0; code < 128; code++) {
    const text = String.fromCharCode(code);
    values[`v${code}`] = text;
    expected += `v${code}=${safe.includes(text) ? text : "'" + (text === "'" ? "'\\''" : text) + "'"}\n`;
  }
  const { result, chunks } = run(values);
  assert.equal((await result).exitCode, 0);
  assert.equal(Buffer.concat(chunks).toString(), expected);
});

for (const key of ["", "1name", "bad-name", "é"]) test(`rejects invalid shell key ${JSON.stringify(key)}`, async () => {
  const { result, chunks, errors } = run({ [key]: "value" });
  assert.equal((await result).exitCode, 1);
  assert.equal(chunks.length, 0);
  assert.ok(errors.join("").includes("invalid shell variable name"));
});

for (const delta of [0, -1]) test(`counts Unicode and expanded apostrophes at the output limit (${delta})`, async () => {
  const text = "a".repeat(8191) + "😀''''é", expected = `VALUE='${text.replaceAll("'", "'\\''")}'\n`;
  const { result, chunks, errors } = run({ VALUE: text }, { limits: { maxOutputBytes: Buffer.byteLength(expected) + delta } });
  assert.equal((await result).exitCode, delta === 0 ? 0 : 1);
  if (delta === 0) assert.equal(Buffer.concat(chunks).toString(), expected);
  else { assert.equal(chunks.length, 0); assert.ok(errors.join("").includes("maxOutputBytes")); }
});

for (const mode of ["abort", "reject"] as const) test(`stops shell output after sink ${mode}`, async () => {
  const controller = new AbortController(), reason = new Error(mode);
  let writes = 0;
  const { result } = run({ VALUE: "'😀".repeat(8192) }, {}, { async write() {
    writes++;
    if (mode === "reject") throw reason;
    controller.abort(reason);
  } }, controller.signal);
  await assert.rejects(result, error => error === reason);
  assert.equal(writes, 1);
});
