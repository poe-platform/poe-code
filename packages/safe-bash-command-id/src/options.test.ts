import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments } from "safe-bash-contracts";
import { createIdCommand } from "./index.js";

async function run(args: string[], env: Record<string, string> = {}) {
  let stdout = "", stderr = "";
  const result = await createIdCommand().execute({
    command: "id", args: createCommandArguments(args).args, cwd: "/", env,
    fs: createMemoryFuseFileSystem(), stdin: createBytePipe().readable,
    signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

// GNU getopt_long semantics used by coreutils id 9.7. Reference diagnostics
// recorded with LC_ALL=C; identity values come from the virtual account contract.
test("unique long-option prefixes work and exact group wins over groups", async () => {
  for (const [args, stdout] of [
    [["--us"], "1000\n"], [["--u", "--n"], "sandbox\n"],
    [["--user", "--rea"], "1000\n"], [["--group"], "1000\n"],
    [["--groups", "--ze"], "1000\0"], [["--con"], "virtual_context\n"],
    [["root", "--us"], "0\n"], [["-au"], "1000\n"],
  ] as const) {
    assert.deepEqual(await run([...args], { SELINUX_CONTEXT: "virtual_context" }), { exitCode: 0, stdout, stderr: "" });
  }
});

test("invalid options report GNU diagnostics and the help hint", async () => {
  for (const [arg, error] of [
    ["--g", "option '--g' is ambiguous; possibilities: '--group' '--groups'"],
    ["--gro=x", "option '--gro=x' is ambiguous; possibilities: '--group' '--groups'"],
    ["--us=x", "option '--user' doesn't allow an argument"],
    ["--group=", "option '--group' doesn't allow an argument"],
    ["--he=x", "option '--help' doesn't allow an argument"],
    ["--ver=x", "option '--version' doesn't allow an argument"],
    ["--bogus", "unrecognized option '--bogus'"],
    ["-?", "invalid option -- '?'"],
    ["--=x", "option '--=x' is ambiguous; possibilities: '--context' '--group' '--groups' '--name' '--real' '--user' '--zero' '--help' '--version'"],
  ]) {
    assert.deepEqual(await run([arg!]), {
      exitCode: 1, stdout: "", stderr: `id: ${error}\nTry 'id --help' for more information.\n`,
    });
  }
});

test("POSIXLY_CORRECT stops options at the first operand even when empty", async () => {
  for (const value of ["", "1"]) {
    for (const option of ["-u", "--us", "--help", "--"]) {
      assert.deepEqual(await run(["root", option], { POSIXLY_CORRECT: value }), {
        exitCode: 1, stdout: "uid=0(root) gid=0(root) groups=0(root)\n",
        stderr: `id: '${option}': no such user\n`,
      });
    }
    assert.deepEqual(await run(["--us", "root"], { POSIXLY_CORRECT: value }), {
      exitCode: 0, stdout: "0\n", stderr: "",
    });
  }
  assert.deepEqual(await run(["-u", "--", "--user", "root"]), {
    exitCode: 1, stdout: "0\n", stderr: "id: '--user': no such user\n",
  });
});

test("abbreviated help and version retain sandbox identity and exit immediately", async () => {
  for (const [short, full] of [["--he", "--help"], ["--ver", "--version"]]) {
    const result = await run([short!, "--bogus"]);
    assert.deepEqual(result, await run([full!]));
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.ok(result.stdout.includes("Sandbox VFS-ish/GNU"));
  }
});
