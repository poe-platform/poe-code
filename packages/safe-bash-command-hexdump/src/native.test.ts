import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { run } from "./test-helpers.js";
import { fixtures, cases } from "./fixtures.js";

for (const fixture of cases) test(`BSD 11.1.2ubuntu3: ${fixture.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  for (const [name, hex] of Object.entries(fixtures)) await writeFuseFile(fs, `/${name}`, Buffer.from(hex, "hex"));
  const result = await run([...fixture.args], Buffer.from(fixture.inputHex, "hex"), { dialect: "bsd" }, { fs: fs }, fixture.binary);
  assert.deepEqual(result, { exitCode: fixture.status, stdout: fixture.stdoutHex, stderr: fixture.stderrHex });
});
