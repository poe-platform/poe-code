import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";

for (const mode of ["eval", "eval-all"]) for (const input of ["", "a: 1\n---\na: 2\n"]) {
  for (const [expression, output] of [
    ["select(false) | []", "[]\n"],
    ["select(false) | [.]", "[]\n"],
    ["select(false) | [[.]]", "[]\n"],
    ["select(false) | [1]", "[]\n"],
    ['select(false) | [1 + {}]', "[]\n"],
    ["select(false) | [] | filename", '""\n'],
    ["select(false) | [] | documentIndex", "0\n"],
    ["select(false)", ""],
  ] as const) test(`yq ${mode} ${expression} with ${input ? "two documents" : "empty input"}`, async () => {
    let stdout = "", stderr = "";
    const result = await createYqCommand().execute({
      command: "yq", ...createCommandArguments([mode, "-e", "-ojson", "-I0", expression]),
      cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(input), signal: new AbortController().signal,
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode, output ? 0 : 1, stderr);
    assert.equal(stdout, output.repeat(mode === "eval" && input ? 2 : 1));
    assert.equal(stderr, output ? "" : "Error: no matches found\n");
  });
}
