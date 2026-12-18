import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

for (const invocation of ["pass", "bash -c 'read x; say \"$x\"'", "bash procjob"]) {
  test(`file redirect expansion stays in the child: ${invocation}`, async t => {
    const { shell, fs } = setup();
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    const result = await shell.exec(`say first >row0; say second >row1
      say 'read x; say "$x"' >procjob
      i=0; ${invocation} <"row$((i++))"
      read next <"row$i"; say "next=$next"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "first\nnext=first\n");
  });
}

test("ordinary child redirects share expansion state without changing parent bindings", async t => {
  const { shell, fs } = setup();
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const result = await shell.exec(`say first >row0
    i=0; bash -c 'read x; say "$x"' <"row$((i++))" >"out$i"
    read result <out1; say "$result:$i"`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "first:0\n");
});

for (const invocation of ["read next", "reader"]) {
  test(`parent redirect expansion still updates the parent: ${invocation}`, async t => {
    const { shell, fs } = setup();
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    const result = await shell.exec(`say first >row0; say second >row1
      reader() { read next; }
      i=0; ${invocation} <"row$((i++))"; say "$next:$i"
      read next <"row$i"; say "next=$next"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "first:1\nnext=second\n");
  });
}
