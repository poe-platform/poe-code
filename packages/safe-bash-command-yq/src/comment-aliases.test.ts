import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";

// Query and assignment expectations recorded with Mike yq 4.53.3 and 4.55.1.
const cases: { expression: string; stdout: string }[] = [];
for (const kind of ["head", "line", "foot"]) {
  const canonical = `${kind}_comment`;
  cases.push({ expression: `.a ${canonical} = "note" | .a | ${canonical}`, stdout: "note\n" });
  for (const alias of [`${kind}comment`, `${kind}Comment`]) {
    cases.push(
      { expression: `.a ${alias} = "note" | .a | ${canonical}`, stdout: "note\n" },
      { expression: `.a ${canonical} = "note" | .a | ${alias}`, stdout: "note\n" },
      { expression: `.a ${canonical} = "note" | .a ${alias} |= . + "!" | .a | ${canonical}`, stdout: "cat!\n" },
      { expression: `{"${alias}": "value"} | .${alias} as $${alias} | $${alias}`, stdout: "value\n" },
    );
  }
}

for (const fixture of cases) test(`yq comment aliases: ${fixture.expression}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "", live = 0;
  try {
    const result = await createYqCommand().execute({
      command: "yq", ...createCommandArguments([fixture.expression, "-"]),
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: toByteSource("a: cat\n"),
      memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(live, 0);
    assert.deepEqual([result.exitCode, stdout, stderr], [0, fixture.stdout, ""]);
  } finally {
    await fs.destroy();
  }
});
