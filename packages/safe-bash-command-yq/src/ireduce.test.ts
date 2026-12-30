import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";
import cases from "./ireduce-cases.json" with { type: "json" };

// Missing reduction values become null; ordinary bindings still omit them.
for (const [input, expression, evalOutput, evalAllOutput = evalOutput] of [
  ["{}\n", ".v as $x ireduce ([]; . + [$x])", "[null]\n"],
  ["{}\n", '.v as $x ireduce ([]; . + [{"v":$x}])', '[{"v":null}]\n'],
  ["{}\n", ".v as $x ireduce (0; . + 1)", "1\n"],
  ["{}\n", ".v as $x ireduce ([]; . + [($x // 42)])", "[42]\n"],
  ["{}\n", ". as $x ireduce ([]; . + [$x.v])", "[]\n"],
  ["{}\n", "select(false) as $x ireduce ([42]; . + [$x])", "[42]\n"],
  ["{}\n", ".v as $x | [$x]", "[]\n"],
  ["v: null\n", ".v as $x ireduce ([]; . + [$x])", "[null]\n"],
  ["v: null\n", ".v as $x | [$x]", "[null]\n"],
  ["{}\n---\nv: 3\n---\nv: null\n", ".v as $x ireduce ([]; . + [$x])", "[null]\n[3]\n[null]\n", "[null,3,null]\n"],
  ["{}\n---\nv: 3\n---\nv: null\n", '.v as $x ireduce ([]; . + [{"v":$x}])', '[{"v":null}]\n[{"v":3}]\n[{"v":null}]\n', '[{"v":null},{"v":3},{"v":null}]\n'],
] as const) {
  for (const mode of ["eval", "eval-all"] as const) {
    for (const operand of ["/a.yml", "-"]) {
      test(`yq ${mode} missing bindings from ${operand}: ${expression} on ${JSON.stringify(input)}`, async () => {
        const fs = createMemoryFuseFileSystem();
        const bytes = new TextEncoder().encode(input);
        try {
          await writeFuseFile(fs, "/a.yml", bytes);
          let stdout = "", stderr = "";
          const result = await createYqCommand().execute({
            command: "yq", ...createCommandArguments([mode, "-o=json", "-I=0", expression, operand]),
            cwd: "/", env: {}, fs, stdin: toByteSource(operand === "-" ? input : ""), signal: new AbortController().signal,
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, { exitCode: 0, stdout: mode === "eval" ? evalOutput : evalAllOutput, stderr: "" });
          assert.deepEqual(await readFuseFile(fs, "/a.yml"), bytes);
        } finally { await fs.destroy(); }
      });
    }
  }
}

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
