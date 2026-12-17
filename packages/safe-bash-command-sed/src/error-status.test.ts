import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, FsError, toByteSource } from "safe-bash-contracts";
import { createSedCommand } from "./index.js";

// Recorded GNU sed 4.9 statuses: syntax/options=1, missing input=2,
// missing script or failed output=4. Inputs and outputs below are virtual.
for (const [args, exitCode, diagnostic] of [
  [["s/a/"], 1, "unterminated"],
  [["s/[z-a]/x/"], 1, "range"],
  [["--invalid"], 1, "unsupported option"],
  [["-e"], 1, "requires an argument"],
  [["-f", "/missing.sed"], 4, "ENOENT"],
  [["w /absent/output"], 4, "ENOENT"],
  [["p", "/missing", "/input"], 2, "can't read /missing"],
] as const) {
  test(`sed error status: ${args.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", Buffer.from("a\n"));
    const values = createCommandArguments([...args]);
    let stdout = "", stderr = "";
    const result = await createSedCommand().execute({
      command: "sed", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
      stdin: toByteSource("a\n"), signal: new AbortController().signal,
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
    });
    assert.equal(result.exitCode, exitCode, stderr);
    assert.equal(stdout, exitCode === 2 ? "a\na\n" : "");
    assert.ok(stderr.includes(diagnostic), stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), "a\n");
  });
}

test("sed returns status 4 when stdout fails", async () => {
  const values = createCommandArguments(["p"]);
  let stderr = "";
  const result = await createSedCommand().execute({
    command: "sed", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource("a\n"), signal: new AbortController().signal,
    stdout: { async write() { throw new FsError("EIO", { message: "output failed" }); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
  });
  assert.equal(result.exitCode, 4, stderr);
  assert.ok(stderr.includes("output failed"), stderr);
});
