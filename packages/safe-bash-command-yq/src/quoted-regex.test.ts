import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";
import fixtures from "./quoted-regex-cases.json" with { type: "json" };
import type { MikeLimits } from "./native-work.js";

async function run(args: string[], input: string, limits: Partial<MikeLimits> = {}) {
  let stdout = "", stderr = "";
  const result = await createYqCommand({ limits }).execute({
    command: "yq", ...createCommandArguments(args), cwd: "/work", env: {},
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout += new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes); } },
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

for (const item of fixtures.cases) test(`yq quoted regex: ${item.name}`, async () => {
  const result = await run(item.args, item.input);
  assert.deepEqual([result.exitCode, result.stdout], [item.exitCode, item.stdout]);
  if ("stderr" in item) assert.equal(result.stderr, item.stderr);
  else if (item.exitCode) assert.match(result.stderr, /^Error: /u);
  else assert.equal(result.stderr, "");
});
