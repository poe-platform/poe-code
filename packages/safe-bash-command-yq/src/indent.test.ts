import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";

// Expected layout captured from Mike yq 4.54.3.
for (const [flags, expected] of [
  [[], "a:\n  b:\n    - 1\n    - 2\n"],
  [["-I0"], "a:\n  b:\n    - 1\n    - 2\n"],
  [["-I1"], "a:\n  b:\n    - 1\n    - 2\n"],
  [["-I4"], "a:\n    b:\n        - 1\n        - 2\n"],
] as const) test(`yq YAML indentation ${flags.join(" ") || "default"}`, async () => {
  const source = "a:\n  b:\n    - 1\n    - 2\n";
  for (const mode of ["stdout", "inplace", "split", "nul"]) {
    const fs = createMemoryFileSystem();
    await fs.writeFile("/data.yaml", new TextEncoder().encode(source));
    let stdout = "", stderr = "";
    const modeFlags = mode === "inplace" ? ["-i"] : mode === "split" ? ["-s", '"piece"'] : mode === "nul" ? ["-0"] : [];
    const result = await createYqCommand().execute({
      command: "yq", ...createCommandArguments([...flags, ...modeFlags, ".", "/data.yaml"]),
      cwd: "/", env: {}, fs, stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.deepEqual([result.exitCode, stdout, stderr], [0, mode === "stdout" ? expected : mode === "nul" ? `${expected.slice(0, -1)}\0` : "", ""], mode);
    if (mode === "inplace" || mode === "split") {
      assert.equal(new TextDecoder().decode(await fs.readFile(mode === "inplace" ? "/data.yaml" : "/piece.yml")), expected, mode);
    }
  }
});
