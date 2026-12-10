import { readFuseFile } from "@poe-code/safe-fs/runtime-core";


import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { Shell } from "../../src/shell/shell.js";
import { tryExecFast } from "../../src/shell/sync-extra-evaluators.js";

for (const source of ["echo hi > /dev/null", 'x=$(( 1+1 )); echo "$x" > /dev/null']) {
  test(`redirects retain filesystem admission: ${source}`, () => {
    const shell = {
      _options: {},
      _resolvedLimits: {
        maxSourceBytes: Infinity, maxCommands: Infinity, maxParseUnits: Infinity,
        maxExpansionBytes: Infinity, maxExpansionFields: Infinity,
        maxRedirects: Infinity, maxFileSystemOperations: Infinity,
        maxOutputBytes: Infinity,
      },
      _execCount: 0,
    };
    assert.equal(tryExecFast(shell, source, {}), undefined);
    assert.equal(shell._execCount, 0);
  });
}

test("loop redirects use the supplied inode filesystem", async context => {
  const backing = createMemoryFuseFileSystem();
  const core = backing;
  const names: string[] = [];
  const shell = new Shell({ fs: {
    ...core,
    async create(parent, name, options) {
      names.push(new TextDecoder().decode(name));
      return core.create!(parent, name, options);
    },
  } });
  context.after(() => shell.dispose());
  const result = await shell.exec('for target in one two three; do : > "$target"; done');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(names, ["one", "two", "three"]);
  for (const name of names) assert.deepEqual(await readFuseFile(backing, `/${name}`), new Uint8Array());
});
