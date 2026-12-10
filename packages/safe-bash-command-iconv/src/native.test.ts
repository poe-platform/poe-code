import { writeFuseFile, mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { unicodePolicy } from "./unicode-policy.js";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { run } from "./helpers.js";
import { fixtures, cases } from "./fixtures.js";

for (const fixture of cases) test(`${unicodePolicy[fixture.name] ? "Unicode policy" : "glibc 2.31-0ubuntu9.18"}: ${fixture.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  for (const [name, hex] of Object.entries(fixtures)) await writeFuseFile(fs, `/${name}`, Buffer.from(hex, "hex"));
  await mkdirFusePath(fs, "/directory");
  const result = await run([...fixture.args], Buffer.from(fixture.inputHex, "hex"), {}, { fs: fs, env: { LC_ALL: fixture.locale } });
  assert.deepEqual(result, unicodePolicy[fixture.name] ?? { exitCode: fixture.status, stdoutHex: fixture.stdoutHex, stderrHex: fixture.portableStderrHex });
});
