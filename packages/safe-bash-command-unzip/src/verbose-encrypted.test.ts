import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts";
import { createUnzipCommand } from "./index.js";
import reference from "./fixtures/verbose-encrypted.json" with { type: "json" };

for (const [name, report] of Object.entries(reference.reports)) {
  test(`unzip verbose ${name} sizes, ratios and methods match Info-ZIP`, async () => {
    const fs = createMemoryFuseFileSystem();
    const archive = Buffer.from(reference.archive, "base64");
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/sample.zip", archive);
    let stdout = "", stderr = "";
    const context: CommandContext = {
      command: "unzip", args: report.args, fs, cwd: "/work", env: {}, signal: new AbortController().signal,
      stdin: { [Symbol.asyncIterator]() { throw new Error("listing must not request a password"); } },
      stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
      stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
    };
    const result = await createUnzipCommand().execute(context);
    assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, { exitCode: 0, stdout: report.stdout, stderr: "" });
    assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => new TextDecoder().decode(entry.name)), ["sample.zip"]);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/sample.zip")), archive);
  });
}
