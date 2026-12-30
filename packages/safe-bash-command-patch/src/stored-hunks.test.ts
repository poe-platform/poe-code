import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { Budget } from "safe-bash-diff-engine/shared";
import { applyHunks, parseUnified, type HunkApplication, type HunkOutcome, type PatchLine } from "./unified.js";
import { applyStoredHunks } from "./stored-hunks.js";
import { TargetDocuments, targetBytes } from "./stored-target.js";
import { filesystem } from "./helpers.test.js";

for (const stored of [false, true]) test(`insertion at EOF carries displacement to later hunks: stored=${stored}`, async () => {
  const fs = await filesystem();
  const context: CommandContext = { fs, cwd: "/work", env: {}, command: "patch", args: [], signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} } };
  const budget = new Budget(context, {}), documents = new TargetDocuments(budget);
  try {
    const [patch] = await parseUnified("--- target\n+++ target\n@@ -2,0 +3 @@\n+first\n@@ -3,0 +5 @@\n+last\n\\ No newline at end of file\n", budget);
    const outcomes: HunkOutcome[] = [];
    let actual: string;
    if (stored) {
      const result = await applyStoredHunks(await documents.load(targetBytes("one")), patch!, 0, budget, false, { outcomes }, documents);
      const bytes: Uint8Array[] = [];
      for await (const chunk of result.range(0, result.size)) bytes.push(chunk);
      actual = Buffer.concat(bytes).toString();
    } else actual = await applyHunks("one", patch!, 0, budget, false, { outcomes });
    assert.equal(actual, "one\nfirst\nlast");
    assert.deepEqual(outcomes.map(({ failed, line, offset, fuzz }) => ({ failed, line, offset, fuzz })), [
      { failed: false, line: 2, offset: -1, fuzz: 0 },
      { failed: false, line: 3, offset: -2, fuzz: 0 },
    ]);
  } finally { await documents.close(); }
});

for (const [original, options] of [
  ["head\nold\ntail\n", {}],
  ["head\nold\ntail\n", { ifdef: "FLAG" }],
  ["head\nother\ntail\n", { merge: "merge" }],
  ["head\nother\ntail\n", { merge: "diff3" }],
  ["head\nnew\ntail\n", { merge: "diff3" }],
  ["HEAD\nold\ntail\n", { merge: "merge" }],
  ["head\nold\nTAIL\n", { merge: "diff3" }],
] as const) test(`stored hunk matching avoids copied line lists: ${JSON.stringify({ original, options })}`, async () => {
  const fs = await filesystem();
  const context: CommandContext = { fs, cwd: "/work", env: {}, command: "patch", args: [], signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} } };
  const budget = new Budget(context, {}), documents = new TargetDocuments(budget);
  Reflect.set(documents.cache, "maxPages", 2); // Explicit small budget exercises spill and cleanup.
  try {
    const [patch] = await parseUnified("--- target\n+++ target\n@@ -1,3 +1,3 @@\n head\n-old\n+new\n tail\n", budget);
    const expectedOutcomes: HunkOutcome[] = [], actualOutcomes: HunkOutcome[] = [];
    const application: HunkApplication = { ...options, partial: true };
    const fuzz = application.merge ? 0 : 2;
    const expected = await applyHunks(original, patch!, fuzz, new Budget(context, {}), false, { ...application, outcomes: expectedOutcomes });
    const guarded = { ...patch!, hunks: patch!.hunks.map(hunk => ({ ...hunk, lines: new Proxy(hunk.lines, {
      get(target, key, receiver) { if (["filter", "map", "slice"].includes(String(key))) assert.fail(`copied hunk lines: ${String(key)}`); return Reflect.get(target, key, receiver); },
    }) })) };
    const result = await applyStoredHunks(await documents.load(targetBytes(original)), guarded, fuzz, budget, false,
      { ...application, outcomes: actualOutcomes }, documents);
    let actual = "";
    for await (const bytes of result.range(0, result.size)) actual += new TextDecoder().decode(bytes);
    assert.equal(actual, expected);
    assert.deepEqual(actualOutcomes, expectedOutcomes);
  } finally { await documents.close(); }
  assert.deepEqual(await readFuseDirectory(fs, "/work"), []);
});

for (const failure of ["none", "storage", "cancel"]) test(`generated hunk indexes spill through caller storage: ${failure}`, async t => {
  const fs = await filesystem();
  const controller = new AbortController(), reason = new Error("hunk spill stopped");
  const context: CommandContext = { fs, cwd: "/work", env: {}, command: "patch", args: [], signal: controller.signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} } };
  const budget = new Budget(context, {}), documents = new TargetDocuments(budget);
  Reflect.set(documents.cache, "maxPages", 2); // Explicit small budget exercises spill and cleanup.
  const count = 8192, block = new TextEncoder().encode("same\n".repeat(32));
  const original = await documents.load({ async *[Symbol.asyncIterator]() { for (let at = 0; at < count; at += 32) yield block; } });
  // Generate metadata on demand so the fixture cannot hide another retained list.
  const lines = new Proxy([] as PatchLine[], { get(_target, key) {
    if (key === "length") return count * 2;
    if (typeof key === "string" && String(Number(key)) === key) {
      const index = Number(key);
      return index >= 0 && index < count * 2 ? { kind: index < count ? "-" : "+", text: index < count ? "same\n" : "next\n" } : undefined;
    }
    assert.fail(`unexpected hunk collection access: ${String(key)}`);
  } });
  let opened = 0, closed = 0, writes = 0;
  const core = fs, anonymous = core.createAnonymous!.bind(core), write = core.write!.bind(core), release = core.release.bind(core);
  const scratch = new Set<Awaited<ReturnType<typeof anonymous>>["fh"]>();
  t.mock.method(core as Required<typeof core>, "createAnonymous", async (...args: Parameters<typeof anonymous>) => {
    const entry = await anonymous(...args); opened++; scratch.add(entry.fh);
    return entry;
  });
  t.mock.method(core as Required<typeof core>, "write", async (...args: Parameters<typeof write>) => {
    if (scratch.has(args[1])) {
        assert.ok(args[3].length <= 16384); writes++;
        if (failure === "storage") throw reason;
        if (failure === "cancel") controller.abort(reason);
    }
    return write(...args);
  });
  t.mock.method(core, "release", async (...args: Parameters<typeof release>) => {
    if (scratch.delete(args[1])) closed++;
    return release(...args);
  });
  try {
    const result = applyStoredHunks(original, { oldPath: "target", newPath: "target", oldEpoch: false, newEpoch: false,
      hunks: [{ oldStart: 1, oldCount: count, newStart: 1, newCount: count, lines }] }, 0, budget, false, {}, documents);
    if (failure !== "none") await assert.rejects(result, error => error === reason);
    else {
      const output = await result;
      assert.equal(output.length, count); assert.equal(output.size, count * 5);
      let position = 0;
      for await (const bytes of output.range(0, output.size)) for (const byte of bytes) assert.equal(byte, "next\n".charCodeAt(position++ % 5));
    }
  } finally { await documents.close(); }
  assert.ok(writes > 0); assert.equal(closed, opened);
  assert.deepEqual(await readFuseDirectory(fs, "/work"), []);
});
