import assert from "node:assert/strict";
import { test } from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

for (const [name, source, stdout, exitCode, diagnostic] of [
  ["continue skips an invalid row", 'declare -A a; for key in "" valid; do read "a[\\$key]" <<<value || continue; done; echo "saved=${a[valid]} count=${#a[@]}"', "saved=value count=1\n", 0, "a[$key]: bad array subscript"],
  ["if reaches else without inserting a key", 'declare -A a; key=; if read "a[\\$key]" <<<value; then echo unexpected; else echo "recovered:$? count=${#a[@]}"; fi', "recovered:1 count=0\n", 0, "a[$key]: bad array subscript"],
  ["nameref preserves partial assignment and consumes the record", 'declare -A a=([saved]=old); key=; declare -n ref="a[\\$key]"; last=old; read first ref last; status=$?; read next; echo "$status $first $last $next ${a[saved]} ${#a[@]}"', "1 one old next old 1\n", 0, "a[$key]: bad array subscript"],
  ["handled failure under errexit", 'set -e; declare -A a; key=; read "a[\\$key]" <<<value || echo "recovered:$?"; echo "count=${#a[@]}"', "recovered:1\ncount=0\n", 0, "a[$key]: bad array subscript"],
  ["unhandled failure under errexit", 'set -e; declare -A a; key=; read "a[\\$key]" <<<value; echo unexpected', "", 1, "a[$key]: bad array subscript"],
  ["direct assignment still aborts", 'declare -A a; key=; a[$key]=value || echo unexpected; echo unexpected', "", 1, "associative array: bad array subscript"],
  ["printf still recovers", 'declare -A a; key=; printf -v "a[\\$key]" %s value || echo "recovered:$?"; echo "count=${#a[@]}"', "recovered:1\ncount=0\n", 0, "a[$key]: bad array subscript"],
] as const) {
  test(`empty associative destination: ${name}`, async t => {
    const { shell } = setup();
    for (const command of basicCommands()) shell.register(command);
    t.after(() => shell.dispose());
    const result = await shell.exec(source, { stdin: "one two three\nnext\n" });
    assert.equal(result.stdout, stdout);
    assert.equal(result.exitCode, exitCode);
    assert.equal(result.stderr, `shell: line 1: ${diagnostic}\n`);
  });
}
