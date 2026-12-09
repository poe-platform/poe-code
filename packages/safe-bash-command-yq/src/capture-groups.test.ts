import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";
import cases from "./capture-group-cases.json" with { type: "json" };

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

// Raw output captured from Mike yq 4.54.3, including ordered duplicate keys.
for (const item of cases) test(`yq capture: ${item.name}`, async () => {
  assert.deepEqual(await run(item.args, item.input), {
    exitCode: item.exitCode, stdout: item.stdout, stderr: item.stderr,
  });
});
