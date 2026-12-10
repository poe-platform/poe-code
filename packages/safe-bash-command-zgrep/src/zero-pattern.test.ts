import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource, type ByteSource } from "safe-bash-contracts";
import { createGrepCommand } from "safe-bash-command-grep";
import { createZgrepCommand } from "./index.js";
import cases from "./zero-pattern-cases.json" with { type: "json" };

async function run(command: string, args: string[], stdin: ByteSource) {
  let stdout = "", stderr = "";
  const result = await (command === "grep" ? createGrepCommand() : createZgrepCommand()).execute({
    command, ...createCommandArguments(args), cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin, signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

// GNU grep and zgrep reference: zero limits can skip unused regex validation.
for (const item of cases) test(`${item.command} ${item.args.join(" ")} input ${item.inputHex}`, async () => {
  const result = await run(item.command, item.args, toByteSource(Buffer.from(item.inputHex, "hex")));
  assert.equal(result.exitCode, item.exitCode, result.stderr);
  assert.equal(result.stdout, item.stdout);
  assert.equal(Boolean(result.stderr), item.hasError, result.stderr);
  if (item.error) assert.ok(result.stderr.toLowerCase().includes(item.error), result.stderr);
});
