import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";
import { basicCommands } from "../../src/commands/basic.js";
import { createChecksumCommands } from "../../src/commands/bytes/checksums/index.js";

test("md5sum preserves non-UTF-8 manifest names through command substitution", async context => {
  const { shell, fs, commands } = setup({ cwd: "/" });
  context.after(() => shell.dispose());
  for (const command of [...basicCommands(), ...createChecksumCommands()]) commands.register(command);
  await writeFuseFile(fs, "/raw", new Uint8Array());
  await writeFuseFile(fs, "/\ufffd", Uint8Array.of(1));
  await writeFuseFile(fs, "/sums", Buffer.from("d41d8cd98f00b204e9800998ecf8427e  \xff\n", "latin1"));
  const lookup = fs.lookup;
  context.mock.method(fs, "lookup", (...[parent, name, options]: Parameters<typeof lookup>) => lookup(parent,
    name.length === 1 && name[0] === 255 ? Buffer.from("raw") : name, options));
  const result = await shell.exec("checked=$(md5sum -c sums); status=$?; printf '%s:%s\\n' \"$status\" \"$checked\"");
  assert.deepEqual({ exitCode: result.exitCode, stderr: result.stderr }, { exitCode: 0, stderr: "" });
  assert.deepEqual(Buffer.from(result.stdoutBytes), Buffer.from("0:\xff: OK\n", "latin1"));
});
