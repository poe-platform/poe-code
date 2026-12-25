import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

async function run(expression: string[], mode = 0o755) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/keep", new TextEncoder().encode("b"));
  await setattrFusePath(fs, "/keep", { mode });
  let stdout = "", stderr = "", live = 0;
  const result = await createFindCommand().execute({
    command: "find", args: ["keep", ...expression], cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) {
      live += bytes;
      assert.ok(live <= 64 * 1024);
      return () => { live -= bytes; };
    } },
    async invoke() { assert.fail("unreachable -exec action"); },
  });
  assert.equal(live, 0);
  return { result: { ...result, stdout, stderr }, fs };
}

// Recorded GNU findutils 4.9.0: numeric +mode is invalid, before traversal/actions.
for (const expression of [
  ["-perm", "+111"],
  ["-perm", "+111", "-delete"],
  ["-delete", "-perm", "+111"],
  ["-true", "-o", "-perm", "+111", "-delete"],
  ["-exec", "probe", "{}", ";", "-perm", "+111"],
  ["-perm", "+000", "-delete"],
  ["-perm", "+755", "-delete"],
]) {
  test(`find rejects numeric plus permissions before actions: ${expression.join(" ")}`, async () => {
    const { result, fs } = await run(expression);
    const operand = expression[expression.indexOf("-perm") + 1];
    assert.deepEqual(result, { exitCode: 1, stdout: "", stderr: `find: invalid mode '${operand}'\n` });
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/keep")), "b");
    assert.equal((await statFusePath(fs, "/keep")).mode! & 0o7777, 0o755);
  });
}

for (const [operand, mode, matches] of [
  ["/111", 0o755, true], ["/111", 0o644, false],
  ["-111", 0o755, true], ["-111", 0o100, false],
  ["755", 0o755, true], ["755", 0o111, false],
  ["+x", 0o111, true], ["+x", 0o755, false],
  ["/+x", 0o100, true], ["-+x", 0o755, true],
] as const) {
  test(`find preserves permission matching and lazy actions: ${operand} on ${mode.toString(8)}`, async () => {
    const { result, fs } = await run(["-perm", operand, "-delete"], mode);
    assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
    if (matches) await assert.rejects(statFusePath(fs, "/keep"), { code: "ENOENT" });
    else assert.equal((await statFusePath(fs, "/keep")).mode! & 0o7777, mode);
  });
}
