import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";

import cases from "./yaml-indent-cases.json" with {type: "json"};

// Expected layout captured from Mike yq 4.54.3.
for (const {args: flags, stdout: expected, input: source, name} of cases) test(`yq YAML ${name}`, async () => {
  for (const mode of ["stdout", "inplace", "split", "nul"]) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/data.yaml", new TextEncoder().encode(source));
    let stdout = "", stderr = "";
    const modeFlags = mode === "inplace" ? ["-i"] : mode === "split" ? ["-s", '"piece"'] : mode === "nul" ? ["-0"] : [];
    const result = await createYqCommand().execute({
      command: "yq", ...createCommandArguments([...flags, ...modeFlags, ".", "/data.yaml"]),
      cwd: "/", env: {}, fs: fs, stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.deepEqual([result.exitCode, stdout, stderr], [0, mode === "stdout" ? expected : mode === "nul" ? `${expected.slice(0, -1)}\0` : "", ""], mode);
    if (mode === "inplace" || mode === "split") {
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, mode === "inplace" ? "/data.yaml" : "/piece.yml")), expected, mode);
    }
  }
});
