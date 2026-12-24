import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createPrCommand, evalSyncPr } from "./index.js";
import cases from "./numbering-cases.json" with { type: "json" };

// Recorded GNU coreutils 9.4 bytes with LC_ALL=C and TZ=UTC0.
for (const fixture of cases) {
  test(`pr selected-page numbering: ${fixture.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    for (const [path, contents] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, path, new TextEncoder().encode(contents));
    }
    const values = createCommandArguments(fixture.args);
    let stdout = "", stderr = "";
    const result = await createPrCommand().execute({
      command: "pr", args: values.args, argumentValues: values, cwd: "/",
      env: { LC_ALL: "C", TZ: "UTC0" }, fs,
      stdin: toByteSource(fixture.input), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ stdout, stderr, exitCode: result.exitCode }, {
      stdout: fixture.stdout, stderr: "", exitCode: 0,
    });
  });
}

test("pr synchronous evaluator starts explicit numbering on the selected page", () => {
  const fixture = cases.find(fixture => fixture.name === "vertical-explicit")!;
  assert.equal(evalSyncPr(new TextEncoder().encode(fixture.input), fixture.args), fixture.stdout);
});
