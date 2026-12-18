import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

for (const operator of [">&", "<&"]) {
  test(`${operator} duplicates input access and shares the cursor after closing the original`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(`say first >input; say second >>input; exec 3<input; exec 4${operator}3; read -r -u3 first; exec 3<&-; read -r -u4 second; say "$? [$first] [$second]"`);
    assert.equal(result.stdout, "0 [first] [second]\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });

  test(`${operator} duplicates output access after closing the original`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(`exec 3>stream; exec 4${operator}3; exec 3>&-; say row >&4; say "$? [$(<stream)]"`);
    assert.equal(result.stdout, "0 [row]\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });

  test(`${operator} rejects missing and closed source descriptors`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    for (const source of [`: 4${operator}3`, `exec 3>stream; exec 3>&-; : 4${operator}3`]) {
      const result = await shell.exec(source);
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes("3: Bad file descriptor"), result.stderr);
    }
  });
}

test("an input descriptor duplicated with >& remains read-only", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec('say record >input; exec 3<input; exec 4>&3; exec 3<&-; say changed >&4; say "write:$?"; read -r -u4 row; say "$? [$row] [$(<input)]"');
  assert.equal(result.stdout, "write:1\n0 [record] [record]\n");
  assert.ok(result.stderr.includes("Bad file descriptor"), result.stderr);
  assert.equal(result.exitCode, 0);
});

test("an output descriptor duplicated with <& remains write-only", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec('exec 3>stream; exec 4<&3; exec 3>&-; read -r -u4 row; say "read:$? [$row]"; say record >&4; say "$? [$(<stream)]"');
  assert.equal(result.stdout, "read:1 []\n0 [record]\n");
  assert.ok(result.stderr.includes("Bad file descriptor"), result.stderr);
  assert.equal(result.exitCode, 0);
});
