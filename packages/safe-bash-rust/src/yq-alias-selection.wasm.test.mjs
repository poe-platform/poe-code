import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq preserves selected aliases and expands JSON`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const [definition, json] of [['"same"', '"same"'], ['[1, 2]', '[1,2]'], ['true', 'true'], ['7', '7'], ['{x: 1}', '{"x":1}']]) {
      const input = `a: &v ${definition}\nb: *v\n`;
      for (const expression of ['.b', '.b?', '.b | select(.)', '.b as $v | $v']) {
        for (const [flags, expected] of [['', '*v\n'], ['--unwrapScalar=false', '*v\n'], ['-P', '*v\n'], ['-0', '*v\0'], ['-ojson -I0', `${json}\n`]]) {
          const command = `yq ${flags} '${expression}'`;
          const result = await shell.exec(command, {stdin: input});
          assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""], `${command}: ${definition}`);
        }
      }
      assert.equal((await shell.exec("yq '[.b, .b]'", {stdin: input})).stdout, '- *v\n- *v\n');
      await shell.exec('cat > /input.yaml', {stdin: input});
      const split = await shell.exec(`yq -s '"piece"' .b /input.yaml; cat /piece.yml`);
      assert.deepEqual([split.exitCode, split.stdout, split.stderr], [0, '*v\n', '']);
      const saved = await shell.exec('yq -i .b /input.yaml; cat /input.yaml');
      assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, '*v\n', '']);
    }
    for (const [input, expression, expected] of [
      ['a: &v true\nb: *v\n', '.b != false', 'true\n'],
      ['a: &v same\nb: *v\n', '.b | . = "new"', 'new\n'],
      ['a: &v same\nb: *v\n', '.b = "new"', 'a: &v same\nb: new\n'],
      ['a: &v same\nb: *v\n', 'explode(.) | .b', 'same\n'],
      ['a: &first same\nb: *first\n---\na: &second other\nb: *second\n', '.b', '*first\n---\n*second\n'],
      ['a: &v same\nb: *v\nc: &v other\nd: *v\n', '.b, .d', '*v\n*v\n'],
    ]) {
      const result = await shell.exec(`yq '${expression}'`, {stdin: input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""], expression);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
