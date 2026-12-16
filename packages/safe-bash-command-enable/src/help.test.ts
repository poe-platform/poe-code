import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { createEnableCommand } from "./index.js";

const help = JSON.parse(readFileSync(new URL("./fixtures/help.json", import.meta.url), "utf8"));

// GNU Bash 5.2.21, LC_ALL=C; omit the host shell's diagnostic prefix.
for (const { args, exitCode, stdout, stderr } of [
  { args: ["--help"], ...help },
  { args: ["-n", "--help", "echo"], ...help },
  { args: ["-z"], exitCode: 2, stdout: "", stderr: "enable: -z: invalid option\nenable: usage: enable [-a] [-dnps] [-f filename] [name ...]\n" },
  { args: ["-nz", "echo"], exitCode: 2, stdout: "", stderr: "enable: -z: invalid option\nenable: usage: enable [-a] [-dnps] [-f filename] [name ...]\n" },
  { args: ["--", "--help"], exitCode: 1, stdout: "", stderr: "enable: --help: not a shell builtin\n" },
  { args: ["echo", "--help"], exitCode: 1, stdout: "", stderr: "enable: --help: not a shell builtin\n" },
]) {
  test(`enable ${args.join(" ")} preserves Bash output and status`, async () => {
    const disabled = new Set(["test"]);
    let actualStdout = "";
    let actualStderr = "";
    const context = { args, signal: new AbortController().signal,
      stdout: { write(bytes: Uint8Array) { actualStdout += new TextDecoder().decode(bytes); } },
      stderr: { write(bytes: Uint8Array) { actualStderr += new TextDecoder().decode(bytes); } },
    } as unknown as CommandContext;
    const result = await createEnableCommand({ builtins: new Set(["echo", "test"]), disabled }).execute(context);
    assert.equal(result.exitCode, exitCode);
    assert.equal(actualStdout, stdout);
    assert.equal(actualStderr, stderr);
    assert.deepEqual([...disabled], ["test"]);
  });
}

test("enable help and diagnostics respect output admission and cancellation", async () => {
  const disabled = new Set(["test"]);
  const context = { signal: new AbortController().signal,
    stdout: { write() { assert.fail("output must be admitted first"); } },
    stderr: { write() { assert.fail("diagnostics must be admitted first"); } },
  } as unknown as CommandContext;
  for (const args of [["-n", "--help", "echo"], ["-nz", "echo"]]) {
    const command = createEnableCommand({ builtins: new Set(["echo", "test"]), disabled, limits: { maxOutputBytes: 1 } });
    await assert.rejects(async () => command.execute({ ...context, args }), /output limit/);
    const reason = new Error("cancelled");
    await assert.rejects(async () => command.execute({ ...context, args, signal: AbortSignal.abort(reason) }), error => error === reason);
    assert.deepEqual([...disabled], ["test"]);
  }
});
