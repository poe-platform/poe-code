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
    nameHex: string;
    source: string;
    route: "direct" | "command" | "builtin";
    expected: { status: number; stdoutHex: string; stderrHex: string };
  }[];
};
for (const fixture of reference.records) test(`command name primary 5.3 independent: ${fixture.locale}: ${fixture.name}`, async context => {
  const bytes = Buffer.from(fixture.nameHex, "hex");
  assert.equal(bytes.toString("hex"), fixture.nameHex);
  const quoted = `$'${[...bytes].map(byte => `\\${byte.toString(8).padStart(3, "0")}`).join("")}'`;
  const source = `name=${quoted}; printf '%s' "$name"; ${fixture.route === "direct" ? "" : `${fixture.route} `}"$name"`;
  assert.equal(source, fixture.source);
  assert.equal(fixture.expected.stdoutHex, fixture.nameHex);
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()), env: { LC_ALL: fixture.locale } });
  for (const command of basicCommands()) shell.register(command);
  context.after(() => shell.dispose());
  const actual = await shell.exec(source);
  assert.equal(actual.exitCode, fixture.expected.status, fixture.name);
  assert.deepEqual(Buffer.from(actual.stdoutBytes), bytes, fixture.name);
  assert.deepEqual(Buffer.from(actual.stderrBytes), Buffer.from(fixture.expected.stderrHex, "hex"), fixture.name);
});
