import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "safe-bash-contracts/filesystem";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand, type YqLimits } from "./index.js";
import cases from "./properties-output-cases.json" with { type: "json" };

async function run(input: string, inplace = false, limits: Partial<YqLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    if (inplace) await writeFuseFile(fs, "/input.json", new TextEncoder().encode(input));
    const args = ["-p=json", "-o=props", ".", inplace ? "/input.json" : "-"];
    if (inplace) args.unshift("-i");
    const result = await createYqCommand({ limits }).execute({
      command: "yq", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      stdin: toByteSource(inplace ? "" : input), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    const file = inplace ? new TextDecoder().decode(await readFuseFile(fs, "/input.json")) : undefined;
    return { exitCode: result.exitCode, stdout, stderr, file };
  } finally { await fs.destroy(); }
}

// Recorded with Mike Farah yq 4.54.3 and independently read back by its props decoder.
for (const item of cases) for (const inplace of [false, true]) {
  test(`properties output ${item.name}${inplace ? " in-place" : ""}`, async () => {
    assert.deepEqual(await run(item.input, inplace), {
      exitCode: 0, stdout: inplace ? "" : item.stdout, stderr: "",
      file: inplace ? item.stdout : undefined,
    });
  });
}

for (const inplace of [false, true]) test(`properties escaped output respects byte limits${inplace ? " in-place" : ""}`, async () => {
  const input = JSON.stringify({ "é key with many spaces": " \n\\" });
  const expected = "é\\ key\\ with\\ many\\ spaces = \\ \\n\\\\\n";
  const maxOutputBytes = new TextEncoder().encode(expected).length;
  assert.deepEqual(await run(input, inplace, { maxOutputBytes }), {
    exitCode: 0, stdout: inplace ? "" : expected, stderr: "", file: inplace ? expected : undefined,
  });
  const result = await run(input, inplace, { maxOutputBytes: maxOutputBytes - 1 });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /maxOutputBytes/);
  assert.equal(result.file, inplace ? input : undefined);
});
