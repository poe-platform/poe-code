import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "safe-bash-contracts/filesystem";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";
import cases from "./table-empty-cases.json" with { type: "json" };

async function run(format: string, input: string, mode: "stdin" | "file" | "inplace", expression = ".") {
  const fs = createMemoryFuseFileSystem();
  const filename = `/input.${format}`;
  let stdout = "", stderr = "";
  try {
    if (mode !== "stdin") await writeFuseFile(fs, filename, new TextEncoder().encode(input));
    const args = [`-p=${format}`, "-o=json", "-I=0", expression, mode === "stdin" ? "-" : filename];
    if (mode === "inplace") args.unshift("-i");
    const result = await createYqCommand().execute({
      command: "yq", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      stdin: toByteSource(mode === "stdin" ? input : ""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    const file = mode === "stdin" ? undefined : new TextDecoder().decode(await readFuseFile(fs, filename));
    return { exitCode: result.exitCode, stdout, stderr, file };
  } finally { await fs.destroy(); }
}

// Recorded with Mike Farah yq 4.54.3; tests do not need a native executable.
for (const item of cases) test(`table decoding: ${item.name}`, async () => {
  assert.deepEqual(await run(item.format, item.input, "stdin"), {
    exitCode: 0, stdout: item.stdout, stderr: "", file: undefined,
  });
});

for (const format of ["csv", "tsv"]) {
  const input = format === "csv" ? "name,note\nalice,\n" : "name\tnote\nalice\t\n";
  const expected = '[{"name":"alice","note":null}]\n';
  for (const mode of ["file", "inplace"] as const) test(`${format} empty cell from ${mode}`, async () => {
    assert.deepEqual(await run(format, input, mode), {
      exitCode: 0, stdout: mode === "inplace" ? "" : expected, stderr: "",
      file: mode === "inplace" ? expected : input,
    });
  });
  test(`${format} empty cell has null type`, async () => {
    assert.deepEqual(await run(format, input, "stdin", ".[0].note | tag"), {
      exitCode: 0, stdout: '"!!null"\n', stderr: "", file: undefined,
    });
  });
  for (const value of ["\u00a0", "\u2003", "# literal", "'literal'"]) test(`${format} preserves literal ${JSON.stringify(value)}`, async () => {
    const delimiter = format === "csv" ? "," : "\t";
    assert.deepEqual(await run(format, `name${delimiter}note\nalice${delimiter}${value}\n`, "stdin"), {
      exitCode: 0, stdout: JSON.stringify([{ name: "alice", note: value }]) + "\n", stderr: "", file: undefined,
    });
  });
}
