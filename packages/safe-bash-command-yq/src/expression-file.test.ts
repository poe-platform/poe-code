import { readFuseFile, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";

for (const mode of ["stdout", "inplace", "split"] as const) test(`yq reads expression files through native handles for ${mode}`, async () => {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/work");
  await writeFuseFile(memory, "/work/expression", new TextEncoder().encode(".count += 1"));
  await writeFuseFile(memory, "/work/filename", new TextEncoder().encode('"result"'));
  await writeFuseFile(memory, "/work/input.yaml", new TextEncoder().encode("count: 1\n"));
  const fs = memory;
  const args = ["--from-file", "expression", ...(mode === "inplace" ? ["-i"] : mode === "split" ? ["--split-exp-file", "filename"] : []), "input.yaml"];
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(args), cwd: "/work", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [0, mode === "stdout" ? "count: 2\n" : "", ""]);
  if (mode !== "stdout") assert.equal(new TextDecoder().decode(await readFuseFile(memory, `/work/${mode === "inplace" ? "input.yaml" : "result.yml"}`)), "count: 2\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(memory, "/work/expression")), ".count += 1");
});
