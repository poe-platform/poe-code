import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "../../src/contracts/index.js";
import { setup } from "./helpers.js";
import { basicCommands } from "../../src/commands/basic.js";
import { createChecksumCommands, evalSyncChecksum } from "../../src/commands/bytes/checksums/index.js";

const hash = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const manifest = `${hash}  /small\n${hash}  /large\n`;

test("checksum adapter defers oversized verification targets with ignore-missing", () => {
  assert.equal(evalSyncChecksum("sha256sum", new TextEncoder().encode(manifest), ["-c", "--ignore-missing"],
    name => new Uint8Array(name === "/large" ? 16385 : 0)), undefined);
});

test("checksum verification reports oversized mismatches through a pipeline", async context => {
  const { shell, commands, fs } = setup();
  context.after(() => shell.dispose());
  for (const command of [...basicCommands(), ...createChecksumCommands()]) commands.register(command);
  await writeFuseFile(fs, "/small", new Uint8Array());
  await writeFuseFile(fs, "/large", new Uint8Array(16385));
  const result = await shell.exec(`printf '%s' '${manifest}' | sha256sum -c --ignore-missing`);
  assert.deepEqual({ stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode }, {
    stdout: "/small: OK\n/large: FAILED\n",
    stderr: "sha256sum: WARNING: 1 computed checksum did NOT match\n",
    exitCode: 1,
  });
});
