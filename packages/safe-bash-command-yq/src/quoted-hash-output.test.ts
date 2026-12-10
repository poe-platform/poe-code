import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { parse } from "yaml";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";

test("yq in-place edits preserve hashes in string values and keys", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const value of ["Invoice #2701", "Invoice\t#2701", "#2701", "Invoice#2701"]) {
    await writeFuseFile(fs, "/report.yaml", new TextEncoder().encode(`revision: 4\nid: ${JSON.stringify(value)}\n"${value}": keep\n`));
    let stderr = "";
    const result = await createYqCommand().execute({
      command: "yq", ...createCommandArguments(["-i", ".revision += 1", "/report.yaml"]),
      cwd: "/", env: {}, fs: fs, stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: {async write() { assert.fail("in-place edit wrote to stdout"); }},
      stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }},
    });
    assert.equal(result.exitCode, 0, stderr);
    const saved = new TextDecoder().decode(await readFuseFile(fs, "/report.yaml"));
    assert.deepEqual(parse(saved), {revision: 5, id: value, [value]: "keep"});
  }
});
