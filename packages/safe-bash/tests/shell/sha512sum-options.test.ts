import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";
import { basicCommands } from "../../src/commands/basic.js";
import { createChecksumCommands } from "../../src/commands/bytes/checksums/index.js";
import { sha512sumCommands } from "../../src/commands/sha512sum/index.js";

// GNU coreutils 9.5 digest.c/getopt_long: unique prefixes equal full options.
const hash = "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f";

test("sha512sum accepts GNU prefixes and preserves strict verification", async context => {
  const { shell, commands } = setup();
  context.after(() => shell.dispose());
  for (const command of [...basicCommands(), ...createChecksumCommands()]) commands.register(command);
  const result = await shell.exec(`printf abc > input; sha512sum --bin input; sha512sum input --binary; printf '${hash}  input\\n' | sha512sum --chec --str; printf '${hash}  input\\n' | sha512sum --check --strict`);
  assert.deepEqual({ stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode }, {
    stdout: `${hash} *input\n${hash} *input\ninput: OK\ninput: OK\n`, stderr: "", exitCode: 0,
  });
  const invalid = await shell.exec(`printf 'invalid\\n${hash}  input\\n' | sha512sum --chec --str`);
  assert.equal(invalid.stdout, "input: OK\n");
  assert.equal(invalid.exitCode, 1);
  assert.ok(invalid.stderr.includes("1 line is improperly formatted"), invalid.stderr);
});

test("sha512sum treats options after a POSIX operand as filenames", async context => {
  const { shell, commands } = setup();
  context.after(() => shell.dispose());
  for (const command of [...basicCommands(), ...createChecksumCommands()]) commands.register(command);
  const result = await shell.exec("printf abc > input; printf abc > ./--bin; POSIXLY_CORRECT= sha512sum input --bin; sha512sum --bin input");
  assert.deepEqual({ stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode }, {
    stdout: `${hash}  input\n${hash}  --bin\n${hash} *input\n`, stderr: "", exitCode: 0,
  });
});

test("sha512sum public plugin uses the same option parser", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  shell.use(sha512sumCommands());
  const result = await shell.exec("sha512sum --bin", { stdin: "abc" });
  assert.deepEqual({ stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode }, {
    stdout: `${hash} *-\n`, stderr: "", exitCode: 0,
  });
  const invalid = await shell.exec("sha512sum --str");
  assert.equal(invalid.stdout, "");
  assert.equal(invalid.exitCode, 1);
  assert.ok(invalid.stderr.includes("meaningful only when verifying checksums"), invalid.stderr);
});
