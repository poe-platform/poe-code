import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";
import { basicCommands } from "../../src/commands/basic.js";
import { createChecksumCommands } from "../../src/commands/bytes/checksums/index.js";

test("sha256sum exposes GNU failure status and preserves successful hashing", async context => {
  const { shell, commands } = setup();
  context.after(() => shell.dispose());
  for (const command of [...basicCommands(), ...createChecksumCommands()]) commands.register(command);
  const result = await shell.exec("sha256sum --unknown; printf '%s\\n' \"$?\"; printf abc | sha256sum");
  assert.deepEqual({ stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode }, {
    stdout: "1\nba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  -\n",
    stderr: "sha256sum: unrecognized option '--unknown'\nTry 'sha256sum --help' for more information.\n",
    exitCode: 0,
  });
});
