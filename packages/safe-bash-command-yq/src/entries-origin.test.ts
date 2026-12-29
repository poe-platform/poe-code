import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";
import cases from "./entries-origin-cases.json" with { type: "json" };

// Recorded with Mike Farah yq 4.53.3. Root replacements and nested
// projections have different origins; from_entries preserves its input origin.
for (const item of cases) for (const mode of ["eval", "eval-all"]) {
  test(`yq entries origin: ${mode} ${item.expression} on ${item.input.split("\n")[0]}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stdout = "", stderr = "", live = 0;
    try {
      const result = await createYqCommand().execute({
        command: "yq", ...createCommandArguments([mode, item.expression]),
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: toByteSource(item.input),
        memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual([result.exitCode, stdout, stderr, live], [0, item.stdout, "", 0]);
    } finally { await fs.destroy(); }
  });
}

for (const [args, expected] of [
  [["with_entries(.)"], "a: 1\na: 2\n"],
  [["to_entries | from_entries"], "a: 1\na: 2\n"],
  [["."], "a: 1\n---\na: 2\n"],
  [["-N", "."], "a: 1\na: 2\n"],
  [["-N", "with_entries(.)"], "a: 1\na: 2\n"],
  [["-o=json", "-I=0", "with_entries(.)"], '{"a":1}\n{"a":2}\n'],
  [["filename"], "first.yml\nsecond.yml\n"],
  [["to_entries | filename"], "\n\n"],
  [["with_entries(.) | fileIndex"], "0\n0\n"],
] as const) {
  test(`yq entries origin across files: ${args.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stdout = "", stderr = "";
    try {
      await writeFuseFile(fs, "/first.yml", new TextEncoder().encode("a: 1\n"));
      await writeFuseFile(fs, "/second.yml", new TextEncoder().encode("a: 2\n"));
      const result = await createYqCommand().execute({
        command: "yq", ...createCommandArguments([...args, "first.yml", "second.yml"]),
        fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual([result.exitCode, stdout, stderr], [0, expected, ""]);
    } finally { await fs.destroy(); }
  });
}
