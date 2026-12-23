import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createGetoptCommand } from "./index.js";

const fs = createMemoryFuseFileSystem();
after(() => fs.destroy());
const context: CommandContext = {
  command: "getopt", args: [], cwd: "/", env: {}, fs, stdin: toByteSource(""),
  stdout: { async write() { assert.fail("unexpected stdout"); } },
  stderr: { async write() { assert.fail("unexpected stderr"); } },
  signal: new AbortController().signal,
};

for (const args of [[], ["-o", "a:", "--", "-a", "x".repeat(512)]]) {
  test(`owning budget denies admission with ${args.length} arguments`, async () => {
    const reason = new Error("execution budget denied");
    await assert.rejects(async () => createGetoptCommand().execute({
      ...context, args, checkBudget() { throw reason; },
    }), error => error === reason);
  });
}

for (const phase of ["argument conversion", "schema parsing", "quoting"] as const) {
  test(`owning budget stops ${phase} without publishing the pending output`, async () => {
    const reason = new Error(`execution budget exhausted during ${phase}`);
    const stdout: string[] = [];
    let active = phase === "argument conversion";
    let checks = 0;
    await assert.rejects(async () => createGetoptCommand().execute({
      ...context,
      args: ["-o", "", "-l", "a".repeat(512), "--", "'".repeat(512)],
      env: {
        get POSIXLY_CORRECT() {
          if (phase === "schema parsing") active = true;
          return "";
        },
      },
      checkBudget() { if (active && ++checks === 128) throw reason; },
      stdout: { async write(bytes) {
        stdout.push(new TextDecoder().decode(bytes));
        if (phase === "quoting") active = true;
      } },
    }), error => error === reason);
    assert.equal(checks, 128);
    assert.deepEqual(stdout, phase === "quoting" ? [" --"] : []);
  });
}

test("an admitted owning budget preserves util-linux output", async () => {
  const value = "x".repeat(512);
  let stdout = "";
  let checks = 0;
  const result = await createGetoptCommand().execute({
    ...context, args: ["-o", "a:", "--", "-a", value],
    checkBudget() { checks++; },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(stdout, ` -a '${value}' --\n`);
  assert.ok(checks > 1);
});
