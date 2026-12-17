import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createSeqCommand } from "./index.js";

async function run(args: string[]) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createSeqCommand().execute({
    command: "seq", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: (async function* () { assert.fail("seq must not read stdin"); yield new Uint8Array(); })(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

// GNU coreutils 9.4 accepts unique information prefixes only before operands.
test("seq information prefixes reach the shared parser through the command factory", async () => {
  const help = await run(["--help"]);
  assert.equal(help.exitCode, 0);
  assert.equal(help.stderr, "");
  assert.ok(help.stdout.startsWith("Usage: seq "));
  assert.deepEqual(await run(["--he"]), help);
  assert.deepEqual(await run(["--sep", ":", "--he"]), help);
  assert.deepEqual(await run(["--ver"]), {
    exitCode: 0, stdout: "seq (safe-bash virtual implementation)\n", stderr: "",
  });
});

test("seq treats information after an operand as invalid numeric input", async () => {
  for (const args of [["2", "--help"], ["-2", "--version"], ["--", "--he"]]) {
    assert.deepEqual(await run(args), {
      exitCode: 1, stdout: "",
      stderr: `seq: invalid floating point argument: '${args.at(-1)}'\nTry 'seq --help' for more information.\n`,
    });
  }
  assert.deepEqual(await run(["--sep", "--help", "2"]), {
    exitCode: 0, stdout: "1--help2\n", stderr: "",
  });
});
