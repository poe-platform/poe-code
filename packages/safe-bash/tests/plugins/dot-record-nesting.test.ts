import assert from "node:assert/strict";
import test from "node:test";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDotCommand } from "../../src/commands/dot/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

test("bundled dot rejects excessive record nesting without partial output", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/out.svg", new TextEncoder().encode("unchanged"));
  for (const args of [["-Tsvg"], ["-Tsvg", "-o", "/out.svg"]]) {
    let stdout = "", stderr = "";
    const result = await createDotCommand().execute({
      command: "dot",
      args: createCommandArguments(args).args,
      cwd: "/",
      env: {},
      fs,
      signal: new AbortController().signal,
      stdin: toByteSource(`digraph { a [shape=record,label="${"{".repeat(257)}x${"}".repeat(257)}"] }`),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 1);
    assert.equal(stdout, "");
    assert.equal(stderr, "dot: Record nesting exceeds 256\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.svg")), "unchanged");
  }
});
