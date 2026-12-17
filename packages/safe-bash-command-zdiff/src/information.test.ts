import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createZdiffCommand } from "./index.js";

async function run(args: string[], maxDecodedBytes = 0) {
  const fs = createMemoryFuseFileSystem();
  const bytes = new TextEncoder().encode("unchanged\n");
  try {
    for (const name of ["/a", "/--help", "/--version"]) await writeFuseFile(fs, name, bytes);
    const carrier = createCommandArguments(args);
    let stdout = "", stderr = "";
    const result = await createZdiffCommand({ maxDecodedBytes }).execute({
      command: "zdiff", args: carrier.args, argumentValues: carrier, fs, cwd: "/", env: {},
      stdin: { [Symbol.asyncIterator]() { assert.fail("information must not read stdin"); } },
      signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    for (const name of ["/a", "/--help", "/--version"]) assert.deepEqual(await readFuseFile(fs, name), bytes);
    return { exitCode: result.exitCode, stdout, stderr };
  } finally { await fs.destroy(); }
}

// GNU gzip 1.12's zdiff wrapper recognizes --h* and --v* before invoking diff.
// Its scan stops at -- and skips arguments of the separate -[CDFISUWXx] options.
for (const option of ["--h", "--he", "--hel", "--help", "--v", "--ve", "--ver", "--vers", "--versi", "--versio", "--version"]) {
  test(`zdiff ${option} reports command information without input access`, async () => {
    const result = await run([option, "missing.gz"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.ok(result.stdout.startsWith(option.startsWith("--h") ? "Usage: zdiff " : "zdiff (safe-bash)"), result.stdout);
    assert.ok(result.stdout.endsWith("\n"));
    if (option.startsWith("--h")) {
      assert.ok(result.stdout.includes("FILE1 [FILE2]"));
      assert.ok(result.stdout.includes("--help"));
      assert.ok(result.stdout.includes("--version"));
    }
  });
}

test("zdiff uses the first information option, even after operands or deferred diff options", async () => {
  const help = await run(["--help"]);
  const version = await run(["--version"]);
  assert.deepEqual(await run(["missing.gz", "--help", "--version"]), help);
  assert.deepEqual(await run(["--unknown", "--version", "--help"]), version);
  assert.deepEqual(await run(["-U", "0", "--help"]), help);
});

test("zdiff leaves information spellings after -- and in option arguments to diff", async () => {
  assert.deepEqual(await run(["--", "--help", "--version"], 100), { exitCode: 0, stdout: "", stderr: "" });
  assert.deepEqual(await run(["-D", "--help", "a", "a"], 100), { exitCode: 0, stdout: "unchanged\n", stderr: "" });
  const result = await run(["-U", "--help", "a", "a"]);
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("invalid context length: --help"), result.stderr);
});
