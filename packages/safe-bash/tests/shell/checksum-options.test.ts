import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";
import { basicCommands } from "../../src/commands/basic.js";
import { createChecksumCommands } from "../../src/commands/bytes/checksums/index.js";

test("sha256sum prefixes and POSIX information boundaries survive shell execution", async context => {
  const { shell, commands } = setup();
  context.after(() => shell.dispose());
  for (const command of [...basicCommands(), ...createChecksumCommands()]) commands.register(command);
  // GNU coreutils 9.5: POSIXLY_CORRECT makes every argument after input a filename.
  const hash = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
  const result = await shell.exec(": > input; : > ./--bin; : > ./--he; : > ./--ver; sha256sum --bin input; sha256sum input --binary; POSIXLY_CORRECT= sha256sum input --bin --he --ver");
  assert.deepEqual({ stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode }, {
    stdout: `${hash} *input\n${hash} *input\n${hash}  input\n${hash}  --bin\n${hash}  --he\n${hash}  --ver\n`,
    stderr: "",
    exitCode: 0,
  });
  const help = await shell.exec("sha256sum --help");
  const abbreviated = await shell.exec("sha256sum input --he");
  assert.ok(help.stdout.startsWith("Usage: sha256sum "));
  assert.deepEqual({ stdout: abbreviated.stdout, stderr: abbreviated.stderr, exitCode: abbreviated.exitCode }, {
    stdout: help.stdout, stderr: "", exitCode: 0,
  });
});

test("md5sum option prefixes and ordering survive shell execution", async context => {
  const { shell, commands } = setup();
  context.after(() => shell.dispose());
  for (const command of [...basicCommands(), ...createChecksumCommands()]) commands.register(command);
  const hash = "d41d8cd98f00b204e9800998ecf8427e";
  const result = await shell.exec(`: > f; : > ./--binary; md5sum --te --tag f; POSIXLY_CORRECT= md5sum f --binary; result=$(md5sum --te f); printf '%s\\n' "$result"`);
  assert.deepEqual({ stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode }, {
    stdout: `MD5 (f) = ${hash}\n${hash}  f\n${hash}  --binary\n${hash}  f\n`,
    stderr: "",
    exitCode: 0,
  });
});

test("sha1sum unique long-option prefixes survive shell execution", async context => {
  const { shell, commands } = setup();
  context.after(() => shell.dispose());
  for (const command of [...basicCommands(), ...createChecksumCommands()]) commands.register(command);
  // GNU coreutils 9.5 digest.c/getopt_long: unique prefixes equal full options.
  const hash = "a9993e364706816aba3e25717850c26c9cd0d89d";
  const result = await shell.exec(`printf abc > input; sha1sum --bin input; sha1sum --binary input; printf '${hash}  input\\n' | sha1sum --che; printf '${hash}  input\\n' | sha1sum --check`);
  assert.deepEqual({ stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode }, {
    stdout: `${hash} *input\n${hash} *input\ninput: OK\ninput: OK\n`,
    stderr: "",
    exitCode: 0,
  });
  const help = await shell.exec("sha1sum --help");
  const abbreviated = await shell.exec("sha1sum --he");
  assert.ok(help.stdout.startsWith("Usage: sha1sum "));
  assert.deepEqual({ stdout: abbreviated.stdout, stderr: abbreviated.stderr, exitCode: abbreviated.exitCode }, {
    stdout: help.stdout, stderr: "", exitCode: 0,
  });
});
