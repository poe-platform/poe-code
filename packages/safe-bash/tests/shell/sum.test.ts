import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";
import { basicCommands } from "../../src/commands/basic.js";
import { createChecksumCommands } from "../../src/commands/bytes/checksums/index.js";

test("sum is available in checksum pipelines, files and substitutions", async t => {
  const { shell, commands } = setup();
  t.after(() => shell.dispose());
  for (const command of [...basicCommands(), ...createChecksumCommands()]) commands.register(command);
  const result = await shell.exec("printf abc | sum; printf abc >a; sum a; checksum=$(sum <a); echo \"$checksum\"");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "16556     1\n16556     1 a\n16556     1\n");
});

test("checksum composition forwards its cumulative input limit to sum", async t => {
  const { shell, commands } = setup();
  t.after(() => shell.dispose());
  for (const command of [...basicCommands(), ...createChecksumCommands({ limits: { maxInputBytes: 5 } })]) commands.register(command);
  const result = await shell.exec("printf abc >a; sum a a");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "16556     1 a\n");
  assert.match(result.stderr, /EFBIG/);
});
