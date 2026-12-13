import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { basicCommands } from "../../../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { Shell } from "../../../../src/shell/shell.js";

const referenceBytes = readFileSync(new URL("./function-coordinate-review-reference.json", import.meta.url));
const reference = JSON.parse(referenceBytes.toString()) as {
  records: { name: string; source: string; expected: { status: number; stdoutHex: string; stderrHex: string } }[];
};
for (const fixture of reference.records) test(`function coordinate primary 5.3 independent: ${fixture.name}`, async context => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()), env: { LC_ALL: "C" } });
  for (const command of basicCommands()) shell.register(command);
  context.after(() => shell.dispose());
  const actual = await shell.exec(fixture.source);
  assert.equal(actual.exitCode, fixture.expected.status, fixture.source);
  assert.deepEqual(Buffer.from(actual.stdoutBytes), Buffer.from(fixture.expected.stdoutHex, "hex"), fixture.source);
  assert.deepEqual(Buffer.from(actual.stderrBytes), Buffer.from(fixture.expected.stderrHex, "hex"), fixture.source);
});
