import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createGzipCommands } from "../src/commands/gzip/index.js";

test("bundled gzip aliases accept --silent and retain fatal diagnostics", async () => {
  const fs = createMemoryFuseFileSystem();
  const member = Buffer.from("1f8b0800000000000003cb48cdc9c9e7020020303a3606000000", "hex");
  try {
    for (const command of createGzipCommands()) {
      for (const args of [["--silent", "-dc"], ["--silent", "--silent", "missing"]]) {
        let stdout = "", stderr = "";
        const result = await command.execute({
          command: command.name, args, cwd: "/", env: {}, fs,
          signal: new AbortController().signal, stdin: toByteSource(member),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        if (args.includes("missing")) {
          assert.equal(result.exitCode, 1);
          assert.equal(stdout, "");
          assert.ok(stderr.includes("missing"));
        } else {
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stdout, "hello\n");
          assert.equal(stderr, "");
        }
      }
    }
  } finally { await fs.destroy(); }
});
