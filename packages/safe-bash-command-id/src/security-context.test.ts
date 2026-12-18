import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments } from "safe-bash-contracts";
import { createIdCommand, type IdCommandsOptions } from "./index.js";

async function run(args: string[], options: IdCommandsOptions = {}, env: Record<string, string> = {}) {
  const fs = createMemoryFuseFileSystem();
  if (args.some(arg => arg.includes("Z") || arg === "--context")) {
    fs.lookup = async () => { throw new Error("context output must not read account files"); };
  }
  let stdout = "", stderr = "";
  try {
    const result = await createIdCommand(options).execute({
      command: "id", args: createCommandArguments(args).args, cwd: "/", env, fs,
      stdin: createBytePipe().readable, signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally {
    await fs.destroy();
  }
}

// GNU coreutils v9.7 src/id.c: a current-process context follows the groups
// in default output unless POSIXLY_CORRECT is present. Explicit -Z still works.
// Safe Bash obtains the context only from options or the virtual environment.
test("configured process context appears in default output and explicit context output", async () => {
  for (const [options, env, context] of [
    [{ context: "configured" }, {}, "configured"],
    [{}, { SELINUX_CONTEXT: "virtual" }, "virtual"],
    [{ context: "configured" }, { SELINUX_CONTEXT: "virtual" }, "configured"],
  ] as const) {
    assert.deepEqual(await run([], options, env), {
      exitCode: 0, stdout: `uid=1000(sandbox) gid=1000(sandbox) groups=1000(sandbox) context=${context}\n`, stderr: "",
    });
    assert.deepEqual(await run(["-Z"], options, env), {
      exitCode: 0, stdout: `${context}\n`, stderr: "",
    });
  }
});

test("POSIXLY_CORRECT suppresses default context but preserves explicit context and NUL output", async () => {
  for (const value of ["", "1"]) {
    const options = { context: "configured" };
    const env = { POSIXLY_CORRECT: value };
    assert.deepEqual(await run([], options, env), {
      exitCode: 0, stdout: "uid=1000(sandbox) gid=1000(sandbox) groups=1000(sandbox)\n", stderr: "",
    });
    assert.deepEqual(await run(["-Znr", "-z"], options, env), {
      exitCode: 0, stdout: "configured\0", stderr: "",
    });
  }
});

test("unavailable context is omitted by default and fails explicit context requests without account reads", async () => {
  assert.deepEqual(await run([]), {
    exitCode: 0, stdout: "uid=1000(sandbox) gid=1000(sandbox) groups=1000(sandbox)\n", stderr: "",
  });
  for (const args of [["-Z"], ["--context"], ["-Znrz"]]) {
    assert.deepEqual(await run(args), {
      exitCode: 1, stdout: "", stderr: "id: can't get process context\n",
    });
  }
});

test("user operands and selected IDs never include a process or account context", async () => {
  const options = {
    context: "process_context",
    accounts: [{ uid: 2000, gid: 20, user: "alice", group: "staff", context: "account_context" }],
  };
  for (const [args, stdout] of [
    [["sandbox"], "uid=1000(sandbox) gid=1000(sandbox) groups=1000(sandbox)\n"],
    [["root"], "uid=0(root) gid=0(root) groups=0(root)\n"],
    [["alice"], "uid=2000(alice) gid=20(staff) groups=20(staff)\n"],
    [["-u"], "1000\n"], [["-gn"], "sandbox\n"], [["-G"], "1000\n"],
  ] as const) {
    assert.deepEqual(await run([...args], options), { exitCode: 0, stdout, stderr: "" });
  }
});
