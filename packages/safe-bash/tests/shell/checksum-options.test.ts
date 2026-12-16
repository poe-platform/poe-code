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
