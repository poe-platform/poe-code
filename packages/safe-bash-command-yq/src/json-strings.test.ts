import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { utf8Encoder } from "safe-bash-query-engine/bytes";
import { NativeWork, limitsFor } from "./native-work.js";
import { decodeDocuments, loadYaml } from "./nodes.js";
import { createYqCommand } from "./index.js";
import cases from "./json-strings-cases.json" with { type: "json" };

for (const [name, source, expected, encodings] of [
  ["ASCII keys and escaped values", '{"name":"item0","empty":"","escaped":"a\\n\\t\\u0062\\"\\\\"}',
    { name: "item0", empty: "", escaped: 'a\n\tb"\\' }, 0],
  ["Unicode and surrogate replacement", '["é😀","\\ud800","\\udc00","\\ud800\\udc00","\\ud800x\\udc00","\\ufeffx"]',
    ["é😀", "�", "�", "𐀀", "�x�", "\ufeffx"], 6],
] as const) test(`JSON strings preserve ${name} without encoding ASCII`, async t => {
  const yaml = await loadYaml();
  const fs = createMemoryFuseFileSystem();
  const work = new NativeWork({
    command: "yq", ...createCommandArguments([]), cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write() { assert.fail("unexpected output"); } },
    stderr: { async write() { assert.fail("unexpected error output"); } },
  }, limitsFor());
  try {
    const encoded = t.mock.method(utf8Encoder, "encode");
    const documents = await decodeDocuments(source, "-", 0, "json", yaml, work);
    assert.deepEqual(documents.map(document => document.doc.toJSON()), [expected]);
    assert.equal(encoded.mock.callCount(), encodings);
  } finally { await work.close(); await fs.destroy(); }
});

// Recorded from the previous JSON decoder, including its diagnostics and quotas.
for (const item of cases) test(`JSON decoding preserves ${JSON.stringify(item.input)} with ${JSON.stringify(item.limits ?? {})}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    const result = await createYqCommand({ limits: item.limits ?? {} }).execute({
      command: "yq", ...createCommandArguments(["-p=json", "-o=json", "-I=0", item.expression]),
      cwd: "/", env: {}, fs, stdin: toByteSource(item.input), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual([result.exitCode, stdout, stderr], item.expected);
  } finally { await fs.destroy(); }
});

test("JSON string scanning remains cancellable before completing a scalar", async t => {
  const yaml = await loadYaml();
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const reason = new Error("cancel JSON string");
  const work = new NativeWork({
    command: "yq", ...createCommandArguments([]), cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: controller.signal,
    stdout: { async write() { assert.fail("unexpected output"); } },
    stderr: { async write() { assert.fail("unexpected error output"); } },
  }, limitsFor());
  try {
    const tick = work.tick;
    let scalarTicks = 0;
    t.mock.method(work, "tick", function(this: NativeWork, units = 1) {
      // Framing charges 256 at a time; scalar scanning charges each character.
      if (units === 1 && ++scalarTicks === 10) controller.abort(reason);
      return tick.call(this, units);
    });
    await assert.rejects(decodeDocuments(JSON.stringify("x".repeat(64)), "-", 0, "json", yaml, work), error => error === reason);
  } finally { await work.close(); await fs.destroy(); }
});
