import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createMemoryFuseFileSystem } from "../../src/index.js";
import { createYqCommand } from "../../src/commands/yq/index.js";

test("bundled yq preserves exact integers in alternate-format file updates", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode("ids: [9007199254740993, -9223372036854775808, 42]\n");
  await writeFuseFile(fs, "/input.yml", input);
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(["-i", "-otoml", ".", "/input.yml"]),
    cwd: "/", env: {}, fs, stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [0, "", ""]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.yml")), "ids = [9007199254740993, -9223372036854775808, 42]\n");
});
