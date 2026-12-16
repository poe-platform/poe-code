import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

async function run(args: string[], options: Partial<CommandContext> = {}) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/tree/sub", { recursive: true });
  await writeFuseFile(fs, "/tree/sub/a", new TextEncoder().encode("keep"));
  let stdout = "", stderr = "";
  const result = await createFindCommand().execute({
    command: "find", args, cwd: "/", env: {}, fs, stdin: toByteSource(""),
    signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    ...options,
  });
  return { result: { ...result, stdout, stderr }, fs };
}

// GNU find's -quit contract: exit immediately, after running any queued -exec ... +.
for (const expression of [
  ["-quit", "-print"],
  ["-quit", ",", "-print"],
  ["!", "-quit", "-o", "-print"],
  ["(", "-print", "-quit", ")", "-print"],
  ["(", "-print", "-quit", ")", ",", "-print"],
  ["!", "(", "-print", "-quit", ")", "-o", "-print"],
]) {
  test(`find stops the expression immediately: ${expression.join(" ")}`, async () => {
    const { result } = await run(["/tree/sub/a", "/missing", ...expression]);
    assert.deepEqual(result, { exitCode: 0, stdout: expression.includes("(") ? "/tree/sub/a\n" : "", stderr: "" });
  });
}

for (const operator of [[], [","]]) {
  test(`find -quit ${operator.join(" ")} skips exec and delete side effects`, async () => {
    const calls: string[] = [];
    const { result, fs } = await run(["/tree/sub/a", "-quit", ...operator,
      "-exec", "probe", "{}", ";", "-delete"], {
      async invoke(command) { calls.push(command); return { exitCode: 0 }; },
    });
    assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
    assert.deepEqual(calls, []);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/tree/sub/a")), "keep");
  });
}

test("find -depth does not evaluate ancestors after the last child quits", async () => {
  const { result } = await run(["/tree", "-depth", "-print", "-quit"]);
  assert.deepEqual(result, { exitCode: 0, stdout: "/tree/sub/a\n", stderr: "" });
});

for (const exitCode of [0, 1]) {
  test(`find flushes pending exec before quit and retains batch status ${exitCode}`, async () => {
    const calls: string[][] = [];
    const { result } = await run(["/tree/sub/a", "/missing", "-exec", "probe", "{}", "+", "-quit",
      ",", "-exec", "skipped", "{}", "+"], {
      async invoke(command, args) { calls.push([command, ...args]); return { exitCode }; },
    });
    assert.deepEqual(result, { exitCode, stdout: "", stderr: "" });
    assert.deepEqual(calls, [["probe", "/tree/sub/a"]]);
  });
}

test("find preserves actions before quit and skips a short-circuited quit", async () => {
  const { result } = await run(["/tree", "-false", "-quit", "-o", "-print"]);
  assert.deepEqual(result, { exitCode: 0, stdout: "/tree\n/tree/sub\n/tree/sub/a\n", stderr: "" });
});
