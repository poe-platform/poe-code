import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";
import reference from "./regex-dialects.json" with { type: "json" };

for (const { types, pattern, matches } of reference.cases) {
  for (const type of types) test(`GNU find ${type}: ${JSON.stringify(pattern)}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await mkdirFusePath(fs, "/work");
    for (const path of reference.paths) await writeFuseFile(fs, `/work/${path}`, new Uint8Array());
    let stdout = "", stderr = "";
    const result = await createFindCommand().execute({
      command: "find", args: [...reference.paths, "-maxdepth", "0", "-regextype", type, "-regex", pattern, "-print0"],
      cwd: "/work", env: { LC_ALL: "C" }, fs, signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    if (matches === null) {
      assert.equal(result.exitCode, 2, stderr); // Safe Bash's usage-error status.
      assert.equal(stdout, "");
      assert.ok(stderr.includes("invalid regular expression"), stderr);
    } else {
      assert.deepEqual({ ...result, stdout, stderr }, {
        exitCode: 0, stdout: matches.map(index => reference.paths[index] + "\0").join(""), stderr: "",
      });
    }
  });
}

test("find defaults to Emacs operators and applies -regextype only to following predicates", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/ABC", new Uint8Array());
  let stdout = "", stderr = "";
  const result = await createFindCommand().execute({
    command: "find", args: ["ABC", "-iregex", "\\(abc\\)", "-regextype", "posix-extended", "-regex", "(ABC)"],
    cwd: "/work", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: "ABC\n", stderr: "" });
});

test("find validates dialect syntax before deletion", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/keep", new Uint8Array());
  const result = await createFindCommand().execute({
    command: "find", args: ["/keep", "-delete", "-regextype", "posix-basic", "-regex", "\\("],
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() { assert.fail("unexpected output"); } }, stderr: { async write() {} },
  });
  assert.equal(result.exitCode, 2);
  assert.ok(await statFusePath(fs, "/keep"));
});
