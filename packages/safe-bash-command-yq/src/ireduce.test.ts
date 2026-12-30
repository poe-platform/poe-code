import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";
import cases from "./ireduce-cases.json" with { type: "json" };

// Recorded with Mike Farah yq 4.53.3 and 4.54.3; both versions agree.
for (const { expression, outputs } of cases) {
  for (const output of outputs) {
    for (const mode of ["eval", "eval-all"] as const) {
      test(`yq ${mode} ireduce over ${output.documents} documents: ${expression}`, async () => {
        const fs = createMemoryFuseFileSystem();
        const input = new TextEncoder().encode(Array.from({ length: output.documents }, (_, i) => `${i + 1}\n`).join("---\n"));
        try {
          await writeFuseFile(fs, "/a.yml", input);
          let stdout = "", stderr = "";
          const result = await createYqCommand().execute({
            command: "yq", ...createCommandArguments([mode, "-o=json", "-I=0", expression, "/a.yml"]),
            cwd: "/", env: {}, fs, stdin: toByteSource(""), signal: new AbortController().signal,
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, { exitCode: 0, stdout: output[mode], stderr: "" });
          assert.deepEqual(await readFuseFile(fs, "/a.yml"), input);
        } finally { await fs.destroy(); }
      });
    }
  }
}
