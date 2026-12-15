import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { standardCommands } from "../../src/commands/index.js";

// Recorded GNU Bash 5.2 results, LC_ALL=C; no native shell runs in these tests.
for (const [declaration, value, attributes] of [
  ["export a", "new", "ax"],
  ["readonly a", "new", "arx"],
  ["export a=chosen", "chosen", "ax"],
  ["readonly a=chosen", "chosen", "arx"],
] as const) {
  test(`declaration prefix preserves array elements: ${declaration}`, async t => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C" } }).use(standardCommands());
    t.after(() => shell.dispose());
    const result = await shell.exec(`a=([0]=old [4]="keep words"); a=new ${declaration}; ` +
      'echo "${a[@]}"; declare -p a; bash -c \'echo "${a-unset}"\'');
    assert.equal(result.stdout, `${value} keep words\ndeclare -${attributes} a=([0]="${value}" [4]="keep words")\nunset\n`);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}

test("export prefix preserves the array in the reported child-shell reproduction", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C" } }).use(standardCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec('a=(old keep); a=new export a; echo "${a[@]}"; bash -c \'echo "${a-unset}"\'');
  assert.equal(result.stdout, "new keep\nunset\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

test("export prefix retains integer array attributes", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C" } }).use(standardCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec('declare -ai a=([0]=7 [4]=9); a=2+3 export a; declare -p a');
  assert.equal(result.stdout, 'declare -aix a=([0]="5" [4]="9")\n');
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

test("readonly prefix still protects retained array elements", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C" } }).use(standardCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec('a=(old keep); a=new readonly a; trap \'declare -p a\' EXIT; a[1]=changed');
  assert.equal(result.stdout, 'declare -arx a=([0]="new" [1]="keep")\n');
  assert.equal(result.stderr, "shell: line 1: a: readonly variable\n");
  assert.equal(result.exitCode, 1);
});
