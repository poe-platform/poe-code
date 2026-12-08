import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";
import cases from "./merge-flags-cases.json" with {type: "json"};

for (const [operator, expected] of [
  ["*", "a: [2]\nb: 5\n"],
  ["*+", "a: [1, 2]\nb: 5\n"],
  ["*d", "a: [2]\nb: 5\n"],
  ["*?", "a: [2]\n"],
  ["*n", "a: [1]\nb: 5\n"],
] as const) {
  test(`yq eval-all merges files with ${operator}`, async () => {
    const fs = createMemoryFileSystem();
    await fs.mkdir("/work", { recursive: true });
    await fs.writeFile("/work/a.yml", new TextEncoder().encode("a: [1]\n"));
    await fs.writeFile("/work/b.yml", new TextEncoder().encode("a: [2]\nb: 5\n"));
    let stdout = "", stderr = "";
    const result = await createYqCommand().execute({
      command: "yq", ...createCommandArguments(["ea", `select(fi == 0) ${operator} select(fi == 1)`, "a.yml", "b.yml"]),
      cwd: "/work", env: {}, fs: fs.fuse!, signal: new AbortController().signal,
      stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
  });
}

// Mike yq 4.54.3 expectations shared with native Rust and WASM.
for (const item of cases) test(`yq merge flags: ${item.args.at(-1)}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(item.args),
    cwd: "/", env: {}, fs: createMemoryFileSystem().fuse!, stdin: toByteSource(item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [item.exitCode, item.stdout, item.stderr]);
});
