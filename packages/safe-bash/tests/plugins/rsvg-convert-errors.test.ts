import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createCommandArguments, toByteSource } from "../../src/contracts/index.js";
import { createRsvgConvertCommand } from "../../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert reports input failures without shell normalization", async () => {
  let stdout = ""; let stderr = "";
  const result = await createRsvgConvertCommand().execute({
    command: "rsvg-convert", args: createCommandArguments(["missing.svg"]).args,
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(stdout, "");
  assert.ok(stderr.startsWith("rsvg-convert: ENOENT:"), stderr);
});
