import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource, type ByteSource } from "safe-bash-contracts";
import { createGrepCommand } from "safe-bash-command-grep";
import { createZgrepCommand } from "./index.js";
import cases from "./zero-count-cases.json" with { type: "json" };

async function run(command: string, args: string[], stdin: ByteSource) {
  let stdout = "", stderr = "";
  const result = await (command === "grep" ? createGrepCommand() : createZgrepCommand()).execute({
    command, ...createCommandArguments(args), cwd: "/", env: {}, fs: createMemoryFileSystem(),
    stdin, signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

// GNU zgrep reference: decoding still opens input when grep's match limit is zero.
for (const item of cases) test(`${item.command} ${item.args.join(" ")} input ${item.inputHex}`, async () => {
  const result = await run(item.command, item.args, toByteSource(Buffer.from(item.inputHex, "hex")));
  assert.equal(result.exitCode, item.exitCode, result.stderr);
  assert.equal(result.stdout, item.stdout);
  if (item.args.at(-1) === "/") assert.notEqual(result.stderr, "");
  else if (item.error) assert.ok(result.stderr.toLowerCase().includes(item.error), result.stderr);
  else assert.equal(result.stderr, "");
});

test("zgrep zero match limit closes input after its first decoded chunk", async () => {
  let closed = false;
  const stdin = (async function* () {
    try { yield Buffer.from("hit\n"); throw new Error("read beyond the first chunk"); }
    finally { closed = true; }
  })();
  assert.deepEqual(await run("zgrep", ["-m0", "hit"], stdin), { exitCode: 1, stdout: "", stderr: "" });
  assert.equal(closed, true);
});
