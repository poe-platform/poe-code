import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";
import fixture from "./string-separator-cases.json" with { type: "json" };

async function run(args: string[], input: string) {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(args), cwd: "/work", env: {},
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout += new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes); } },
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

// Native Mike yq separator selection, scalar spelling and input semantics.
for (const item of fixture.cases) test(`yq string separator: ${item.args.at(-1)} on ${JSON.stringify(item.input)}`, async () => {
  const result = await run(item.args, item.input);
  assert.deepEqual([result.exitCode, result.stdout], [item.exitCode, item.stdout]);
  if (item.stderr !== undefined) assert.equal(result.stderr, item.stderr);
  else assert.match(result.stderr, /^Error: /u);
});

