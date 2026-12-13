import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { basicCommands } from "../../../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { Shell } from "../../../../src/shell/shell.js";

const referenceBytes = readFileSync(new URL("./command-name-diagnostic-reference.json", import.meta.url));
const reference = JSON.parse(referenceBytes.toString()) as {
  records: { name: string; source: string; status: number; stdoutBase64: string; stderrBase64: string }[];
};

for (const fixture of reference.records) test(`command name primary 5.3: ${fixture.name}`, async context => {
  const shell = new Shell({
    fs: (createMemoryFuseFileSystem()), env: { LC_ALL: "C" },
    extensions: [{ name: "origin-callback", create: () => ({ builtins: [{
      name: "origin_eval", execute: invocation => invocation.evaluate(invocation.argumentValues[0]!),
    }] }) }],
  });
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.register(command);
  const result = await shell.exec(fixture.source);
  assert.equal(result.exitCode, fixture.status, fixture.source);
  assert.deepEqual(Buffer.from(result.stdoutBytes), Buffer.from(fixture.stdoutBase64, "base64"), fixture.source);
  assert.deepEqual(Buffer.from(result.stderrBytes), Buffer.from(fixture.stderrBase64, "base64"), fixture.source);
});
