import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "safe-bash-contracts/filesystem";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand, type YqLimits } from "./index.js";
import cases from "./table-duplicate-cases.json" with { type: "json" };

async function run(item: typeof cases[number], mode: "stdin" | "file" | "inplace", limits: Partial<YqLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  const filename = `/input.${item.format}`;
  let stdout = "", stderr = "";
  try {
    if (mode !== "stdin") await writeFuseFile(fs, filename, new TextEncoder().encode(item.input));
    const args = [`-p=${item.format}`, "-o=json", "-I=0", item.expression, mode === "stdin" ? "-" : filename];
    if (mode === "inplace") args.unshift("-i");
    const result = await createYqCommand({ limits }).execute({
      command: "yq", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      stdin: toByteSource(mode === "stdin" ? item.input : ""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    const file = mode === "stdin" ? undefined : new TextDecoder().decode(await readFuseFile(fs, filename));
    return { exitCode: result.exitCode, stdout, stderr, file };
  } finally { await fs.destroy(); }
}

// Recorded with Mike Farah yq 4.54.3; compare bytes so duplicate keys remain visible.
for (const item of cases) {
  for (const mode of ["stdin", "file", "inplace"] as const) test(`table ${item.name} via ${mode}`, async () => {
    assert.deepEqual(await run(item, mode), {
      exitCode: 0, stdout: mode === "inplace" ? "" : item.stdout, stderr: "",
      file: mode === "stdin" ? undefined : mode === "inplace" ? item.stdout : item.input,
    });
  });
}

for (const format of ["csv", "tsv"]) {
  test(`${format} duplicate entries count toward the parser node limit`, async () => {
    const item = cases.find(item => item.name === `${format}-duplicate-mapping`)!;
    const result = await run(item, "stdin", { maxParserNodes: 5 });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /maxParserNodes/u);
  });
}
