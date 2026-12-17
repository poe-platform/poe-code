import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createXmllintCommand } from "./index.js";

for (const flags of [[], ["--noblanks"]]) for (const [query, expected] of [
  ['//comment()', '<!--note-->'],
  ['//processing-instruction("go")', '<?go yes?>'],
  ['(//item | //é)[1]/child', '<child>A</child>'],
  ['//é/@属性', ' 属性="ok"'],
  ['//item/child/text()', 'A'],
] as const) test(`XPath grammar through xmllint ${flags}: ${query}`, async () => {
  let output = '', errors = '';
  const fs = createMemoryFuseFileSystem();
  const carrier = createCommandArguments([...flags, '--xpath', query, '-']);
  const result = await createXmllintCommand().execute({
    args: carrier.args, arguments: carrier, command: 'xmllint', cwd: '/', env: {},
    signal: new AbortController().signal, fs,
    stdin: toByteSource('<root><!--note--><?go yes?><item><child>A</child></item><é 属性="ok"/></root>'),
    stdout: { async write(bytes: Uint8Array) { output += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { errors += new TextDecoder().decode(bytes); } },
  } as unknown as CommandContext);
  assert.equal(result.exitCode, 0, errors);
  assert.equal(output, expected + '\n');
  assert.equal(errors, '');
  assert.deepEqual(await readFuseDirectory(fs, '/'), []);
});
