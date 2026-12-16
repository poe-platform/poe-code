import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createCsplitCommand, evalSyncCsplit } from "../../src/commands/csplit/index.js";

test("the bundled csplit defers synchronous writes and preserves literal BRE plus", async () => {
  assert.equal(evalSyncCsplit(new TextEncoder().encode("aa\na+\nx\n"), ["-", "/a+/"], undefined, () => {
    assert.fail("the synchronous evaluator must defer without writing files");
  }), undefined);

  const fs = createMemoryFuseFileSystem();
  const argumentValues = createCommandArguments(["-", "/a+/"]);
  let stdout = "", stderr = "";
  const result = await createCsplitCommand().execute({
    command: "csplit", args: argumentValues.args, argumentValues, fs, cwd: "/", env: {},
    stdin: toByteSource("aa\na+\nx\n"), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stdout, "3\n5\n");
  assert.equal(stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/xx00"), new TextEncoder().encode("aa\n"));
  assert.deepEqual(await readFuseFile(fs, "/xx01"), new TextEncoder().encode("a+\nx\n"));
});
