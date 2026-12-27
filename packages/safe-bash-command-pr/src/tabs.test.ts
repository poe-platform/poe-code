import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPrCommand, evalSyncPr } from "./index.js";
import cases from "./tab-cases.json" with { type: "json" };

// Recorded GNU coreutils 9.4 bytes with LC_ALL=C and TZ=UTC0.
for (const fixture of cases) {
  for (const chunkSize of [1, 17]) {
    test(`pr column tabs: ${fixture.name}, ${chunkSize}-byte chunks`, async () => {
      const fs = createMemoryFuseFileSystem();
      for (const [path, contents] of Object.entries(fixture.files)) {
        await writeFuseFile(fs, path, new TextEncoder().encode(contents));
      }
      const values = createCommandArguments(fixture.args);
      let stdout = "", stderr = "";
      const result = await createPrCommand().execute({
        command: "pr", args: values.args, argumentValues: values, cwd: "/",
        env: { LC_ALL: "C", TZ: "UTC0" }, fs,
        stdin: { async *[Symbol.asyncIterator]() {
          const bytes = new TextEncoder().encode(fixture.input);
          for (let offset = 0; offset < bytes.length; offset += chunkSize) {
            yield bytes.subarray(offset, offset + chunkSize);
          }
        } }, signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ stdout, stderr, exitCode: result.exitCode }, {
        stdout: fixture.stdout, stderr: "", exitCode: 0,
      });
    });
  }

  if (Object.keys(fixture.files).length === 0) {
    test(`pr synchronous column tabs: ${fixture.name}`, () => {
      assert.equal(evalSyncPr(new TextEncoder().encode(fixture.input), fixture.args), fixture.stdout);
    });
  }
}
