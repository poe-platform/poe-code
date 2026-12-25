import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createApplyPatchCommands } from "./index.js";
import { fixture, run } from "./helpers.test-support.js";

// Recorded contract: Codex apply_patch c780fc5aa5358f44523dd1bad76a834718f46066
// writes and reports move destinations, as independently executed with Codex 0.177.4,
// and processes file operations in patch order.
const cases = [
  { name: "move to the same path follows write then removal", initial: { file: "old\n" },
    body: "*** Update File: file\n*** Move to: file\n@@\n-old\n+new", summary: "M file\n", final: {}, absent: ["file"] },
  { name: "replace an existing move destination", initial: { source: "old\n", target: "replace me\n" },
    body: "*** Update File: source\n*** Move to: target\n@@\n-old\n+new", summary: "M target\n", final: { target: "new\n" }, absent: ["source"] },
  { name: "move to a new destination", initial: { source: "old\n" },
    body: "*** Update File: source\n*** Move to: target\n@@\n-old\n+new", summary: "M target\n", final: { target: "new\n" }, absent: ["source"] },
  { name: "update the same file twice", initial: { file: "old\n" },
    body: "*** Update File: file\n@@\n-old\n+middle\n*** Update File: ./file\n@@\n-middle\n+new", summary: "M file\nM ./file\n", final: { file: "new\n" }, absent: [] },
  { name: "add then update", initial: {},
    body: "*** Add File: file\n+old\n*** Update File: file\n@@\n-old\n+new", summary: "A file\nM file\n", final: { file: "new\n" }, absent: [] },
  { name: "delete then add a descendant", initial: { file: "old\n" },
    body: "*** Delete File: file\n*** Add File: file/child\n+new", summary: "A file/child\nD file\n", final: { "file/child": "new\n" }, absent: [] },
  { name: "update a move destination", initial: { source: "old\n", target: "replace me\n" },
    body: "*** Update File: source\n*** Move to: target\n@@\n-old\n+middle\n*** Update File: target\n@@\n-middle\n+new", summary: "M target\nM target\n", final: { target: "new\n" }, absent: ["source"] },
];
for (const entry of cases) test(entry.name, async () => {
  const fs = await fixture(entry.initial as Record<string, string>);
  try {
    const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(), stdin: `*** Begin Patch\n${entry.body}\n*** End Patch\n` });
    assert.deepEqual(result, { exitCode: 0, stdout: `Success. Updated the following files:\n${entry.summary}`, stderr: "" });
    for (const [path, expected] of Object.entries(entry.final)) assert.equal(Buffer.from(await readFuseFile(fs, `/work/${path}`)).toString(), expected);
    for (const path of entry.absent) await assert.rejects(readFuseFile(fs, `/work/${path}`), { code: "ENOENT" });
  } finally { await fs.destroy(); }
});

test("a later independent context conflict prevents earlier edits from publishing", async () => {
  // Recorded Codex 0.177.4 leaves a=new after this failure. Safe Bash deliberately
  // preflights independent operations together and retains both original files.
  const fs = await fixture({ a: "old\n", b: "present\n" });
  try {
    const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(),
      stdin: "*** Begin Patch\n*** Update File: a\n@@\n-old\n+new\n*** Update File: b\n@@\n-absent\n+new\n*** End Patch\n" });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /expected context not found: b/u);
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/a")).toString(), "old\n");
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/b")).toString(), "present\n");
  } finally { await fs.destroy(); }
});

for (const target of ["source", "target"]) test(`replacement move retains the ${target} revision guard`, async () => {
  const memory = await fixture({ source: "old\n", target: "replace me\n" });
  const { writeFuseFile } = await import("@poe-code/safe-fs/runtime-core");
  let changed = false;
  const fs = { ...memory, async read(...args: Parameters<typeof memory.read>) {
    const bytes = await memory.read(...args);
    if (!changed) {
      changed = true;
      await writeFuseFile(memory, `/work/${target}`, Buffer.from("concurrent\n"));
    }
    return bytes;
  } };
  try {
    const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(),
      stdin: "*** Begin Patch\n*** Update File: source\n*** Move to: target\n@@\n-old\n+new\n*** End Patch\n" });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("target changed"), result.stderr);
    for (const name of ["source", "target"]) assert.equal(Buffer.from(await readFuseFile(memory, `/work/${name}`)).toString(),
      name === target ? "concurrent\n" : name === "source" ? "old\n" : "replace me\n");
  } finally { await memory.destroy(); }
});

test("repeated paths still count toward maxFiles before mutation", async () => {
  const fs = await fixture({ file: "old\n" });
  try {
    const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands({ limits: { maxFiles: 1 } }),
      stdin: "*** Begin Patch\n*** Delete File: file\n*** Add File: file\n+new\n*** End Patch\n" });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("maxFiles"), result.stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/file")).toString(), "old\n");
  } finally { await fs.destroy(); }
});
