import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

// Recorded GNU Bash controls; say prints its arguments followed by a newline.
for (const [name, source, expected] of [
  ["standalone destination", 'say KEEP >old; path=old; path=new >"$path"; say "old=$(<old)"; [[ -f new ]] && say created', "old=KEEP\ncreated\n"],
  ["snapshot before truncation", 'say KEEP >old; x=$(<old) >old; say "snapshot=$x"; say "old=$(<old)"', "snapshot=KEEP\nold=\n"],
  ["append exactly once", 'path=n; path+=ew >"$path"; say "$path"; [[ -f new ]] && say created', "new\ncreated\n"],
  ["command expands to nothing", 'say KEEP >old; path=old; path=new $unset >"$path"; say "old=$(<old)"; [[ -f new ]] && say created', "old=KEEP\ncreated\n"],
  ["ordinary command prefix destination", 'path=old; path=new say "$path" >"$path"; say "path=$path;old=$(<old)"; [[ ! -f new ]]', "path=old;old=old\n"],
  ["ordinary command prefix snapshot", 'say KEEP >old; x=$(<old) say prefix >old; say "old=$(<old);x=${x-unset}"', "old=prefix;x=unset\n"],
  ["assignment substitution status", 'x=$(exit 7) >out; say "$?:$x"', "7:\n"],
] as const) {
  test(`assignment redirection order: ${name}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  });
}

test("standalone assignment persists when opening its redirect fails", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec('x=new >/missing/out; say "$?:$x"');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "1:new\n");
  assert.ok(result.stderr.includes("/missing/out"));
});
