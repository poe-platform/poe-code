import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { basicCommands } from "../../../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { Shell } from "../../../../src/shell/shell.js";

const referenceBytes = readFileSync(new URL("./command-name-review-reference.json", import.meta.url));
const reference = JSON.parse(referenceBytes.toString()) as {
  records: {
    locale: string;
    name: string;
    source: string;
    expected: { status: number; stdoutHex: string; stderrHex: string };
  }[];
};
for (const fixture of reference.records) test(`command name primary 5.3 independent: ${fixture.locale}: ${fixture.name}`, async context => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()), env: { LC_ALL: fixture.locale } });
  for (const command of basicCommands()) shell.register(command);
  context.after(() => shell.dispose());
  const actual = await shell.exec(fixture.source);
  assert.equal(actual.exitCode, fixture.expected.status, fixture.name);
  assert.deepEqual(Buffer.from(actual.stdoutBytes), Buffer.from(fixture.expected.stdoutHex, "hex"), fixture.name);
  assert.deepEqual(Buffer.from(actual.stderrBytes), Buffer.from(fixture.expected.stderrHex, "hex"), fixture.name);
});
