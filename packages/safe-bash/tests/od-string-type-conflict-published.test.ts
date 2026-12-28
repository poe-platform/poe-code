import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createOdCommand } from "../src/commands/od/index.js";

test("bundled od rejects string and type selections before consuming stdin", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const args of [["-S3", "-tx1"], ["-tx1", "-S3"], ["--strings", "-c"], ["-a", "--strings"], ["--strings", "--format=o2"]]) {
      const argumentValues = createCommandArguments(args);
      let stdout = "", stderr = "";
      let reads = 0;
      const result = await createOdCommand().execute({
        command: "od", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs,
        stdin: (async function* () { reads++; yield new TextEncoder().encode("abc\0def\0"); })(),
        signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 2);
      assert.equal(stdout, "");
      assert.equal(stderr, "od: no type may be specified when dumping strings\n");
      assert.equal(reads, 0);
    }
  } finally {
    await fs.destroy();
  }
});
