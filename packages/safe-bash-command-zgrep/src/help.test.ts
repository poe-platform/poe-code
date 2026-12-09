import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments} from "safe-bash-contracts";
import {createZgrepCommand} from "./index.js";

test("zgrep help describes compressed input and its supported options", async () => {
  let stdout = "", stderr = "";
  const result = await createZgrepCommand().execute({
    command: "zgrep", ...createCommandArguments(["--help"]), cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: {[Symbol.asyncIterator]() {assert.fail("help must not read input");}}, signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.equal(result.exitCode, 0); assert.equal(stderr, "");
  assert.match(stdout, /^Usage: zgrep /u);
  assert.match(stdout, /gzip/u);
  assert.match(stdout, /plain/u);
  assert.doesNotMatch(stdout, /--recursive|--dereference-recursive|--directories|--devices/u);
  assert.match(stdout, /0.*1.*2/u);
});
