import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

async function run(expression: string[]) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/d");
  await writeFuseFile(fs, "/d/a", new Uint8Array());
  let stdout = "", stderr = "";
  const result = await createFindCommand().execute({
    command: "find", args: ["/d", ...expression], cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { result: { ...result, stdout, stderr }, fs };
}

// GNU findutils 4.9.0: -d is an always-true alias for the global -depth option.
for (const expression of [
  ["-d"],
  ["-d", "-a", "-print"],
  ["!", "-d", "-o", "-print"],
  ["-false", "-a", "-d", "-o", "-print"],
  ["(", "-d", "-o", "-false", ")", "-print"],
  ["-d", "-prune", "-print"],
]) {
  test(`find traverses children before parents: ${expression.join(" ")}`, async () => {
    const { result } = await run(expression);
    assert.deepEqual(result, { exitCode: 0, stdout: "/d/a\n/d\n", stderr: "" });
  });
}

for (const expression of [
  ["-d", "-prune", "-delete", "-print"],
  ["-prune", "-delete", "-d", "-print"],
]) {
  test(`find accepts explicit depth for prune and delete: ${expression.join(" ")}`, async () => {
    const { result, fs } = await run(expression);
    assert.deepEqual(result, { exitCode: 0, stdout: "/d/a\n/d\n", stderr: "" });
    await assert.rejects(statFusePath(fs, "/d"), { code: "ENOENT" });
  });
}
