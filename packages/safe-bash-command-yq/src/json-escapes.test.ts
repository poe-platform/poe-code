import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import {evalSyncYqPrep} from "./sync.js";

// Mike yq 4.54.3 uses Go JSON string escaping, including Unicode separators.
for (const [value, escaped] of [["a\u2028b", "a\\u2028b"], ["a\u2029b", "a\\u2029b"], ["a\x7fb", "a\x7fb"], ["a\bb", "a\\bb"], ["a\fb", "a\\fb"], ["<λ&😀>", "<λ&😀>"]] as const) {
  test(`yq JSON escaping ${JSON.stringify(value)}`, async () => {
    const fs = createMemoryFileSystem();
    const input = JSON.stringify({a: value, [value]: [value]});
    const scalar = `"${escaped}"`;
    const compact = `{"a":${scalar},${scalar}:[${scalar}]}\n`;
    for (const [args, expected] of [
      [["-ojson", ".a"], `${scalar}\n`],
      [["-ojson", "-0", ".a"], `${scalar}\0`],
      [["--output-format=json", "-I0", "."], compact],
      [["-ojson", "-I0", "-r", "."], compact],
      [["-ojson", "-r", ".a"], `${value}\n`],
      [[".a"], `${value}\n`],
    ] as const) {
      let stdout = "", stderr = "";
      const result = await createYqCommand().execute({
        command: "yq", ...createCommandArguments([...args]), cwd: "/", env: {}, fs: fs.fuse!,
        stdin: toByteSource(input), signal: new AbortController().signal,
        stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
      });
      assert.deepEqual([result.exitCode, stdout, stderr], [0, expected, ""], args.join(" "));
    }
  });
}

test("yq synchronous shortcut defers JSON strings needing native escaping", () => {
  for (const value of ["\u2028", "\u2029", "\x7f"]) {
    assert.equal(evalSyncYqPrep(new TextEncoder().encode(JSON.stringify({a: value})), ["-ojson", ".a"]), undefined);
    assert.equal(evalSyncYqPrep(undefined, ["-n", "-ojson", JSON.stringify(value)]), undefined);
  }
});

test("yq accounts for expanded JSON separators before writing output", async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand({limits: {maxOutputBytes: 16}}).execute({
    command: "yq", ...createCommandArguments(["-ojson", "."]), cwd: "/", env: {},
    fs: createMemoryFileSystem().fuse!, stdin: toByteSource('"\\u2028\\u2028\\u2028"'), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.equal(result.exitCode, 1);
  assert.equal(stdout, "");
  assert.match(stderr, /maxOutputBytes/);
});
