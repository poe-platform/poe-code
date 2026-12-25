import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createApplyPatchCommands } from "./index.js";
import { fixture, limitDocumentCache, run } from "./helpers.test-support.js";
import { parse } from "./parser.js";
import { Work } from "./shared.js";
import { settings } from "./options.js";

// Recorded grammar from openai/codex c780fc5aa5358f44523dd1bad76a834718f46066:
// parser.rs and streaming_parser.rs. Environment selection is outside this VFS.
const plain = "*** Begin Patch\n*** Add File: /work/added\n+  literal $(value)  \n*** End Patch";
const cases = [
  ["plain neighbor", plain],
  ["padded envelope", "*** Begin Patch \t\n*** Add File: /work/added\n+  literal $(value)  \n \t*** End Patch"],
  ["padded directive", "*** Begin Patch\n \t*** Add File: /work/added \t\n+  literal $(value)  \n*** End Patch"],
  ["environment metadata", "*** Begin Patch\n \t*** Environment ID: remote \t\n*** Add File: /work/added\n+  literal $(value)  \n*** End Patch"],
  ["environment without space", plain.replace("*** Begin Patch\n", "*** Begin Patch\n*** Environment ID:remote\n")],
  ...["<<EOF", "<<'EOF'", '<<"EOF"'].map(wrapper => [wrapper, `${wrapper}\n${plain}\nEOF\n`]),
  ["wrapper closing suffix", `<<EOF\n${plain}\n  EOF\n`],
  ["long Unicode padding", `*** Begin Patch${"\u2003".repeat(16384)}\n${"\u2003".repeat(16384)}*** Add File: /work/added${"\u2003".repeat(16384)}\n+  literal $(value)  \n*** End Patch`],
];

for (const [name, patch] of cases) test(`apply_patch accepts ${name} without changing payload bytes`, async t => {
  limitDocumentCache(t, 1);
  const fs = await fixture();
  const work = new Work({ command: "apply_patch", args: [], cwd: "/work", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write() {} }, stderr: { async write() {} } }, settings({}));
  try {
    const files = await parse(patch!, work);
    assert.equal(files[0]?.path, "/work/added");
    assert.deepEqual(files[0]?.added, ["  literal $(value)  "]);
  } finally { work.close(); }
  const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(), stdin: patch! });
  assert.deepEqual(result, { exitCode: 0, stdout: "Success. Updated the following files:\nA /work/added\n", stderr: "" });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/added")), "  literal $(value)  \n");
});

test("apply_patch trims directive ends while preserving update context and inserted whitespace", async () => {
  const fs = await fixture({ f: "anchor\nold\n", gone: "delete\n" });
  const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(), stdin:
    "*** Begin Patch \t\n  *** Delete File: /work/gone \t\n  *** Update File: /work/f \t\n*** Move to: /work/moved \t\n@@ anchor \t\n-old\n+  new  \n*** End of File \t\n*** Add File: /work/added \t\n+kept\n  *** End Patch" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "Success. Updated the following files:\nA /work/added\nM /work/moved\nD /work/gone\n");
  assert.equal(result.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/moved")), "anchor\n  new  \n");
  await assert.rejects(readFuseFile(fs, "/work/gone"));
  await assert.rejects(readFuseFile(fs, "/work/f"));
});

for (const [name, patch] of [
  ["empty metadata", plain.replace("*** Begin Patch\n", "*** Begin Patch\n*** Environment ID: \t\n")],
  ["duplicate metadata", plain.replace("*** Begin Patch\n", "*** Begin Patch\n*** Environment ID: one\n*** Environment ID: two\n")],
  ["late metadata", plain.replace("*** End Patch", "*** Environment ID: remote\n*** End Patch")],
  ["mismatched wrapper quotes", `<<"EOF'\n${plain}\nEOF`],
  ["missing wrapper end", `<<EOF\n${plain}`],
  ["missing inner envelope", "<<EOF\n*** Begin Patch\n*** Add File: /work/added\n+new\nEOF"],
  ["padded traversal", plain.replace("*** Add File: /work/added", "  *** Add File: ../escape  ")],
  ["padded move prefix is context", "*** Begin Patch\n*** Update File: /work/f\n  *** Move to: /work/added\n@@\n-old\n+new\n*** End Patch"],
]) test(`apply_patch rejects ${name} before changing files`, async () => {
  const fs = await fixture({ f: "old\n" });
  const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(), stdin: patch! });
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout, "");
  assert.notEqual(result.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/f")), "old\n");
  await assert.rejects(readFuseFile(fs, "/work/added"));
});

for (const [limit, value] of [["maxLines", 4], ["maxPatchBytes", 64], ["maxWork", 256], ["maxPathBytes", 8]] as const) {
  test(`lenient syntax retains ${limit}`, async () => {
    const fs = await fixture();
    const result = await run("apply_patch", [], { fs,
      commands: createApplyPatchCommands({ limits: { [limit]: value } }),
      stdin: `<<EOF\n*** Begin Patch\n*** Environment ID: remote\n${" ".repeat(1024)}*** Add File: /work/added\n+hello\n*** End Patch\nEOF` });
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.stdout, "");
    await assert.rejects(readFuseFile(fs, "/work/added"));
  });
}
