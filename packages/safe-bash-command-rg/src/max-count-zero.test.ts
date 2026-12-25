import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createRgCommand } from "./index.js";
import type { SearchOptions } from "./options.js";

async function run(args: string[], options: SearchOptions = {}, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", new TextEncoder().encode("hit hit\n"));
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createRgCommand(options).execute({
    command: "rg", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    stdin: toByteSource("hit hit\n"), signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

// Recorded ripgrep 14.1.1 and 16.0.0 results; no host command is executed.
for (const path of ["a", "missing", "-"]) {
  test(`zero max-count skips invalid regex and input: ${path}`, async () => {
    assert.deepEqual(await run(["-m0", "[", path]), { exitCode: 1, stdout: "", stderr: "" });
  });
}

test("nonzero max-count still rejects invalid regex", async () => {
  const result = await run(["-m1", "[", "a"]);
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("invalid"));
});

test("zero max-count preserves budget validation and cancellation", async () => {
  const result = await run(["-m0", "[", "missing"], { maxPatternBytes: 0 });
  assert.equal(result.exitCode, 2);
  assert.ok(result.stderr.includes("search limits must be positive safe integers"));
  const reason = new Error("cancel search");
  await assert.rejects(run(["-m0", "[", "missing"], {}, AbortSignal.abort(reason)), error => error === reason);
});

test("zero max-count does not disable file listing", async () => {
  assert.deepEqual(await run(["--files", "-m0", "a"]), { exitCode: 0, stdout: "a\n", stderr: "" });
});
