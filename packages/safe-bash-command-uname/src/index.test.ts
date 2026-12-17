import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments } from "safe-bash-contracts";
import { createUnameCommand } from "./index.js";

async function runUname(args: string[], env: Record<string, string> = {}) {
  const fs = createMemoryFuseFileSystem();
  const stdoutPipe = createBytePipe();
  const stderrPipe = createBytePipe();
  const cmd = createUnameCommand();
  const result = await cmd.execute({
    command: "uname",
    args: createCommandArguments(args).args,
    cwd: "/",
    env,
    fs,
    stdin: createBytePipe().readable,
    stdout: stdoutPipe.writable,
    stderr: stderrPipe.writable,
    signal: new AbortController().signal,
  });
  await stdoutPipe.close();
  await stderrPipe.close();
  const readAll = async (src: typeof stdoutPipe.readable) => {
    const chunks: Uint8Array[] = [];
    for await (const c of src) chunks.push(c);
    return Buffer.concat(chunks).toString("utf8");
  };
  return {
    exitCode: result.exitCode,
    stdout: await readAll(stdoutPipe.readable),
    stderr: await readAll(stderrPipe.readable),
  };
}

test("uname flags and Sandbox VFS-ish/GNU output", async () => {
  assert.equal((await runUname([])).stdout, "Linux\n");
  assert.equal((await runUname(["-s"])).stdout, "Linux\n");
  assert.equal((await runUname(["-n"])).stdout, "sandbox\n");
  assert.equal((await runUname(["-r"])).stdout, "6.6.0-sandbox-vfs\n");
  assert.equal((await runUname(["-v"])).stdout, "#1 SMP Sandbox VFS-ish/GNU\n");
  assert.equal((await runUname(["-m"])).stdout, "x86_64\n");
  assert.equal((await runUname(["-o"])).stdout, "GNU/Linux\n");
  assert.equal(
    (await runUname(["-a"])).stdout,
    "Linux sandbox 6.6.0-sandbox-vfs #1 SMP Sandbox VFS-ish/GNU x86_64 GNU/Linux\n"
  );
  assert.equal((await runUname(["extra"])).exitCode, 1);
});

// GNU coreutils 9.7: --all omits unknown processor/platform values even when
// their individual options are also present, regardless of option order.
for (const args of [
  ["-a"], ["-ap"], ["-ai"], ["-api"], ["-pia"],
  ["-p", "-a", "-i"], ["-i", "-a", "-p"],
  ["--all", "--processor", "--hardware-platform"],
  ["--hardware-platform", "--processor", "--all"],
]) {
  test(`uname ${args.join(" ")} omits unknown processor and platform`, async () => {
    assert.deepEqual(await runUname(args), {
      exitCode: 0,
      stdout: "Linux sandbox 6.6.0-sandbox-vfs #1 SMP Sandbox VFS-ish/GNU x86_64 GNU/Linux\n",
      stderr: "",
    });
  });
}

test("uname explicit processor and platform preserve unknown without --all", async () => {
  assert.deepEqual(await runUname(["-pi"]), {
    exitCode: 0,
    stdout: "unknown unknown\n",
    stderr: "",
  });
});

test("uname --all includes known processor and platform in field order", async () => {
  for (const [processor, platform, fields] of [
    ["custom-cpu", "custom-platform", "custom-cpu custom-platform "],
    ["unknown", "custom-platform", "custom-platform "],
    ["custom-cpu", "unknown", "custom-cpu "],
  ] as const) {
    assert.deepEqual(await runUname(["-api"], { UNAME_P: processor, UNAME_I: platform }), {
      exitCode: 0,
      stdout: `Linux sandbox 6.6.0-sandbox-vfs #1 SMP Sandbox VFS-ish/GNU x86_64 ${fields}GNU/Linux\n`,
      stderr: "",
    });
  }
});

// GNU coreutils 9.7 accepts unique long-option prefixes.
test("uname resolves unique long options and preserves exact and short flags", async () => {
  for (const option of ["--mach", "--machine", "-m"]) {
    assert.deepEqual(await runUname([option]), {
      exitCode: 0, stdout: "x86_64\n", stderr: "",
    });
  }
  for (const [prefix, full] of [["--a", "--all"], ["--kernel-n", "--kernel-name"],
    ["--kernel-r", "--kernel-release"], ["--kernel-v", "--kernel-version"],
    ["--n", "--nodename"], ["--p", "--processor"], ["--ha", "--hardware-platform"],
    ["--o", "--operating-system"], ["--s", "--sysname"], ["--r", "--release"],
    ["--he", "--help"], ["--v", "--version"]]) {
    assert.deepEqual(await runUname([prefix!]), await runUname([full!]));
  }
});

test("uname distinguishes ambiguous, unknown, and operand arguments", async () => {
  assert.deepEqual(await runUname(["--ker"]), {
    exitCode: 1, stdout: "",
    stderr: "uname: option '--ker' is ambiguous; possibilities: '--kernel-name' '--kernel-release' '--kernel-version'\n",
  });
  assert.deepEqual(await runUname(["--missing"]), {
    exitCode: 1, stdout: "", stderr: "uname: unrecognized option '--missing'\n",
  });
  assert.deepEqual(await runUname(["--", "--mach"]), {
    exitCode: 1, stdout: "", stderr: "uname: extra operand '--mach'\n",
  });
});
