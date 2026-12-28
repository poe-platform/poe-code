import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";
import cases from "./key-line-render-cases.json" with { type: "json" };

// Recorded with Mike yq 4.53.3; the original placement cases also match 4.55.1.
for (const item of cases) for (const mode of ["stdin", "file", "inplace"]) for (const width of [1, 7, 65536]) {
  test(`yq key line rendering: ${item.expression}, ${JSON.stringify(item.input)}, ${mode}, ${width} bytes`, async () => {
    const memory = createMemoryFuseFileSystem();
    const fs = { ...memory, read: (...args: Parameters<typeof memory.read>) => {
      args[3] = Math.min(args[3], width);
      return memory.read(...args);
    } };
    let stdout = "", stderr = "", live = 0;
    try {
      if (mode !== "stdin") await writeFuseFile(fs, "/sample.yml", new TextEncoder().encode(item.input));
      const input = new TextEncoder().encode(mode === "stdin" ? item.input : "");
      const result = await createYqCommand().execute({
        command: "yq", cwd: "/", env: {}, fs, signal: new AbortController().signal,
        ...createCommandArguments([...(mode === "inplace" ? ["-i"] : []), item.expression, mode === "stdin" ? "-" : "/sample.yml"]),
        stdin: { async *[Symbol.asyncIterator]() {
          for (let offset = 0; offset < input.length; offset += width) yield input.subarray(offset, offset + width);
        } },
        memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(live, 0);
      assert.deepEqual([result.exitCode, stdout, stderr], [0, mode === "inplace" ? "" : item.expected, ""]);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), mode === "stdin" ? [] : ["sample.yml"]);
      if (mode !== "stdin") assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/sample.yml")), mode === "inplace" ? item.expected : item.input);
    } finally { await memory.destroy(); }
  });
}
