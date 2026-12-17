import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";
import { basicCommands } from "../../src/commands/basic.js";
import { createChecksumCommands } from "../../src/commands/bytes/checksums/index.js";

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
