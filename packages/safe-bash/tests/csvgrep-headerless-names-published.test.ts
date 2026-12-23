import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCsvgrepCommand } from "../src/commands/csvgrep/index.js";

test("bundled csvgrep rejects headerless names after emitting the BOM", async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    const result = await createCsvgrepCommand().execute({
      command: "csvgrep", args: ["--names", "--no-header-row", "-l", "--add-bom"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { [Symbol.asyncIterator]() { throw new Error("input must remain unread"); } },
      stdout: { async write(bytes) { stdout += new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 1);
    assert.equal(stdout, "\ufeff");
    assert.equal(stderr, "RequiredHeaderError: You cannot use --no-header-row with the -n or --names options.\n");
  } finally {
    await fs.destroy();
  }
});
