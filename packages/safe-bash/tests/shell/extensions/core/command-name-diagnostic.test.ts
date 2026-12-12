import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { basicCommands } from "../../../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { Shell } from "../../../../src/shell/shell.js";

const referenceBytes = readFileSync(new URL("./command-name-diagnostic-reference.json", import.meta.url));
const reference = JSON.parse(referenceBytes.toString()) as {
  records: { name: string; source: string; nativeSource: string; status: number; stdoutBase64: string; stderrBase64: string }[];
};

const body = "origin_fn(){ 'origin_\nmissing'; }; origin_fn";
const cases = [
  { name: `function reprint layout ${JSON.stringify(body)}`, source: `:\nprintf '%s' "$(${body})"` },
  { name: "direct multiline unknown command", source: "'origin_\nmissing'" },
];

for (const fixture of cases) test(`command name primary 5.3: ${fixture.name}`, async context => {
  const native = reference.records.find(record => record.name === fixture.name);
  assert.ok(native);
  assert.equal(native.source, fixture.source);
  assert.equal(native.nativeSource, fixture.source);
  const shell = new Shell({
    fs: (createMemoryFuseFileSystem()), env: { LC_ALL: "C" },
    extensions: [{ name: "origin-callback", create: () => ({ builtins: [{
      name: "origin_eval", execute: invocation => invocation.evaluate(invocation.argumentValues[0]!),
    }] }) }],
  });
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.register(command);
  const result = await shell.exec(fixture.source);
  assert.equal(result.exitCode, native.status, fixture.source);
  assert.deepEqual(Buffer.from(result.stdoutBytes), Buffer.from(native.stdoutBase64, "base64"), fixture.source);
  assert.deepEqual(Buffer.from(result.stderrBytes), Buffer.from(native.stderrBase64, "base64"), fixture.source);
});
