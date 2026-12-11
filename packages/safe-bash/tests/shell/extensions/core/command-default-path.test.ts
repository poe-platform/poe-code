import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { basicCommands } from "../../../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { Shell } from "../../../../src/shell/shell.js";

const referenceBytes = readFileSync(new URL("./command-default-path-reference.json", import.meta.url));
const reference = JSON.parse(referenceBytes.toString()) as {
  profile: string; locale: string; oracle: { sha256: string };
  records: { name: string; source: string; status: number; stdoutHex: string; stderrHex: string }[];
};
assert.equal(reference.profile, "primary-5.3");
assert.equal(reference.locale, "C");
assert.equal(reference.oracle.sha256, "a0cfc1af0ff50f6b6e67c638979e2604f1c276c90116937fbaafcabb62ee2b40");
assert.equal(reference.records.length, 1);

function setup() {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()), env: { LC_ALL: "C" } });
  for (const command of basicCommands()) shell.register(command);
  return shell;
}

for (const fixture of reference.records) test(`portable command matches primary C: ${fixture.name}`, async context => {
  const shell = setup(); context.after(() => shell.dispose());
  const result = await shell.exec(fixture.source);
  assert.equal(result.exitCode, fixture.status);
  assert.deepEqual(Buffer.from(result.stdoutBytes), Buffer.from(fixture.stdoutHex, "hex"));
  assert.deepEqual(Buffer.from(result.stderrBytes), Buffer.from(fixture.stderrHex, "hex"));
});

test("nested command flags preserve raw FF without portable lookup", async context => {
  const shell = setup(); context.after(() => shell.dispose());
  const fixture = reference.records[0]!;
  const result = await shell.exec('name=$\'\\377\'; command -- command -- "$name"');
  assert.equal(result.exitCode, fixture.status);
  assert.deepEqual(Buffer.from(result.stdoutBytes), Buffer.from(fixture.stdoutHex, "hex"));
  assert.deepEqual(Buffer.from(result.stderrBytes), Buffer.from(fixture.stderrHex, "hex"));
});
