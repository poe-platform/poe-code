import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";
import fixture from "./regex-quote-cases.json" with { type: "json" };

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

// Expected output captured from Mike yq 4.54.3, including object field order.
for (const item of fixture.cases) test(`yq quoted literals: ${item.args.at(-1)} on ${JSON.stringify(item.input)}`, async () => {
  assert.deepEqual(await run(item.args, item.input), {
    exitCode: item.exitCode, stdout: item.stdout, stderr: item.stderr,
  });
});
