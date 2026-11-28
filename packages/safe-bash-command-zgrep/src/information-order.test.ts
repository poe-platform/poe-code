import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createZgrepCommand} from "./index.js";

for (const [args, expected] of [
  [["--unknown", "--help"], "help"], [["--help", "--unknown"], "help"],
  [["--help", "--version"], "help"], [["--version", "--help"], "version"],
  [["--help=yes", "--version"], "version"], [["--version=yes", "--help"], "help"],
  [["-iVQ"], "version"], [["-Q", "--version"], "version"],
  [["-m", "bad", "--help"], "help"], [["--help", "-r"], "help"],
  [["--he", "--version"], "help"], [["--help", "-f", "/missing"], "help"],
  [["-e", "--help", "--version"], "version"], [["-D", "read", "--help"], "help"],
  [["--", "--help"], "pattern"], [["-e", "--help"], "pattern"],
  [["-r", "--help"], "error"], [["--recursive", "--version"], "error"],
  [["-d", "read", "--help"], "error"], [["-e", "--version"], "pattern"],
] as const) test(`zgrep information order: ${args.join(" ")}`, async () => {
  let stdout = "", stderr = "";
  const result = await createZgrepCommand().execute({
    command: "zgrep", ...createCommandArguments([...args]), cwd: "/", env: {}, fs: createMemoryFileSystem(),
    stdin: expected === "help" || expected === "version" ? { [Symbol.asyncIterator]() { assert.fail("information must not read stdin"); } } : toByteSource("--help\n--version\n"),
    signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.equal(result.exitCode, expected === "error" ? 2 : 0, stderr);
  if (expected === "error") {assert.equal(stdout, ""); assert.match(stderr, /not supported/u);}
  else {
    assert.equal(stderr, "");
    if (expected === "help") assert.match(stdout, /^Usage:/u);
    else assert.equal(stdout, expected === "version" ? "zgrep (safe-bash)\n" : `${args.at(-1)}\n`);
  }
});
