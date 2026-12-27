import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { utf8Encoder } from "safe-bash-query-engine/bytes";
import { Evaluator } from "./evaluate.js";
import { compileExpression } from "./expression.js";
import { NativeWork, limitsFor } from "./native-work.js";
import { loadYaml, root } from "./nodes.js";
import { createYqCommand } from "./index.js";
import cases from "./sort-cases.json" with { type: "json" };

// Recorded from the previous implementation, including mixed scalar spellings,
// aliases, stable ties, multiple keys and UTF-8 replacement of lone surrogates.
for (const item of cases) test(`sort preserves ${item.expression} on ${item.input}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    const result = await createYqCommand().execute({
      command: "yq", ...createCommandArguments(["-o=json", "-I=0", item.expression]),
      cwd: "/", env: {}, fs, stdin: toByteSource(item.input), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual([result.exitCode, stdout, stderr], item.expected);
  } finally { await fs.destroy(); }
});

test("sort_by encodes each compared key once and keeps numeric keys unencoded", async t => {
  const yaml = await loadYaml();
  const fs = createMemoryFuseFileSystem();
  const work = new NativeWork({
    command: "yq", ...createCommandArguments([]), cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write() { assert.fail("unexpected output"); } },
    stderr: { async write() { assert.fail("unexpected error output"); } },
  }, limitsFor());
  try {
    const rows = Array.from({ length: 32 }, (_, id) => ({ id, key: `key-${String((id * 7) % 32).padStart(2, "0")}` }));
    const doc = new yaml.Document(rows);
    const input = root({ doc, filename: "-", fileIndex: 0, documentIndex: 0, format: "yaml" });
    const encoded = t.mock.method(utf8Encoder, "encode");
    const evaluator = new Evaluator(yaml, work);
    const sorted = await evaluator.sort(input, compileExpression(".key"), 0, new Map());
    assert.deepEqual(sorted.toJSON(), [...rows].sort((a, b) => a.key.localeCompare(b.key)));
    assert.equal(encoded.mock.callCount(), rows.length);
    encoded.mock.resetCalls();
    const numeric = await evaluator.sort(input, compileExpression(".id"), 0, new Map());
    assert.deepEqual(numeric.toJSON(), rows);
    assert.equal(encoded.mock.callCount(), 0);
  } finally { await work.close(); await fs.destroy(); }
});

for (const limit of ["maxSteps", "maxNodes", "abort"] as const) test(`sort key caching respects ${limit}`, async t => {
  const yaml = await loadYaml();
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const reason = new Error("cancel cached sort");
  const work = new NativeWork({
    command: "yq", ...createCommandArguments([]), cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: controller.signal,
    stdout: { async write() { assert.fail("unexpected output"); } },
    stderr: { async write() { assert.fail("unexpected error output"); } },
  }, limitsFor(limit === "maxSteps" ? { maxSteps: 6000 } : limit === "maxNodes" ? { maxNodes: 16 } : {}));
  try {
    const doc = new yaml.Document(Array.from({ length: 16 }, (_, id) => "x".repeat(300) + String(id).padStart(2, "0")));
    const input = root({ doc, filename: "-", fileIndex: 0, documentIndex: 0, format: "yaml" });
    const encoded = t.mock.method(utf8Encoder, "encode");
    if (limit === "abort") {
      const tick = work.tick;
      t.mock.method(work, "tick", function(this: NativeWork, units = 1) {
        // Abort on a comparison after the first merge pass filled the cache.
        if (units > 1 && encoded.mock.callCount() === 16) controller.abort(reason);
        return tick.call(this, units);
      });
    }
    await assert.rejects(new Evaluator(yaml, work).sort(input, compileExpression("."), 0, new Map()),
      error => limit === "abort" ? error === reason : error instanceof Error && error.message === `yq limit exceeded: ${limit}`);
    assert.equal(encoded.mock.callCount(), limit === "maxNodes" ? 0 : 16);
  } finally { await work.close(); await fs.destroy(); }
});
