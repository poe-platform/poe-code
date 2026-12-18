import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { Runtime } from "../../src/shell/runtime.js";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

for (const bytes of [false, true]) {
  test(`repeated shifts copy only linear positional entries (${bytes ? "bytes" : "strings"})`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    let entries = 0;
    const replace = Runtime.prototype.replacePositionals;
    const values = Runtime.prototype.positionalValues;
    context.mock.method(Runtime.prototype, "replacePositionals", function (this: Runtime, ...args: Parameters<typeof replace>) {
      entries += args[1].length;
      return replace.apply(this, args);
    });
    context.mock.method(Runtime.prototype, "positionalValues", function (this: Runtime, ...args: Parameters<typeof values>) {
      const result = values.apply(this, args);
      entries += result.length;
      return result;
    });
    for (const count of [128, 256, 512]) {
      entries = 0;
      const argumentsSource = bytes ? Array(count).fill("$'\\377'").join(" ") : `{1..${count}}`;
      const result = await shell.exec(`set -- ${argumentsSource}; n=0; while (( $# )); do x=$1; shift; (( n+=1 )); done; say "$n:$#"`);
      assert.equal(result.stdout, `${count}:0\n`);
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
      assert.ok(entries <= 3 * count, `${count} arguments copied ${entries} entries`);
    }
  });
}

test("shift preserves empty fields, multiple counts and caller arguments", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    set -- drop '' 3 4 5 6 7 8
    shift
    args "$#" "$1" "$2" "\${@:2:2}"
    inner() { shift 2; args "$#" "$@"; set -- replacement; }
    outer() { shift; inner "$@"; args "$#" "$@"; }
    outer a '' c d e f
    args "$#" "$@"
    shift 2; shift 0; args "$#" "$1" "$*"
    shift 9; args "$?" "$#" "$1"
  `);
  assert.equal(result.stdout, '["7","","3","3","4"]["3","d","e","f"]["5","","c","d","e","f"]["7","","3","4","5","6","7","8"]["5","4","4 5 6 7 8"]["1","5","4"]');
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

test("shift retains byte values through functions and session snapshots", async context => {
  const { shell, commands } = setup();
  for (const command of basicCommands()) commands.register(command);
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    set -- drop $'\\377' '' $'\\376' tail
    shift
    f() { shift; printf '<%s>' "$@"; }
    f drop "$@"
    printf '<%s>' "$@"
  `, { onState() {} });
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  const expected = [60, 255, 62, 60, 62, 60, 254, 62, 60, 116, 97, 105, 108, 62];
  assert.deepEqual([...result.stdoutBytes], [...expected, ...expected]);
  const restored = await shell.exec('printf "<%s>" "$@"; shift 2; printf "<%s>" "$@"', { state: result.state });
  assert.equal(restored.stderr, "");
  assert.equal(restored.exitCode, 0);
  assert.deepEqual([...restored.stdoutBytes], [...expected, ...expected.slice(5)]);
});


test("shifted arguments remain visible to arithmetic, indirect expansion and loop snapshots", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    set -- {0..12}; shift 2
    ref=10
    args "$#" "\${#@}" "\${#*}" "$1" "\${10}" "\${!ref}" "$(( $1 + \${10} ))" "\${11+present}" "\${12-missing}"
    args "\${@: -2}" "\${@:2:2}"
    set -- drop a b c; shift
    for x; do args "$x:$1"; shift; done
    args "$#" "\${@-empty}"
  `);
  assert.equal(result.stdout, '["11","11","11","2","11","11","13","present","missing"]["11","12","3","4"]["a:a"]["b:b"]["c:c"]["0","empty"]');
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

test("shifted arguments stay isolated in subshells and command substitutions", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    set -- drop '' a b c; shift
    (shift; args "$#" "$@")
    args "$#" "$@"
    x=$(shift 2; say "$#:$1:$2")
    args "$x" "$#" "$1"
    f() { say "$#:$1:$2"; }
    args "$(f one two)" "$#" "$1"
    set -u; args "\${4}" "\${5-missing}"
  `);
  assert.equal(result.stdout, '["3","a","b","c"]["4","","a","b","c"]["2:b:c","4",""]["2:one:two","4",""]["c","missing"]');
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

test("source restores a shifted caller when supplied arguments and shifts it otherwise", async context => {
  const { shell, fs } = setup();
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/shift.sh", new TextEncoder().encode('shift; args "$#" "$@"'));
  const result = await shell.exec(`
    set -- drop p q r s; shift
    . /shift.sh one two three
    args "$#" "$@"
    . /shift.sh
    args "$#" "$@"
  `);
  assert.equal(result.stdout, '["2","two","three"]["4","p","q","r","s"]["3","q","r","s"]["3","q","r","s"]');
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

test("shift invalidates cached getopts input and keeps byte arguments", async context => {
  const { shell, commands } = setup();
  for (const command of basicCommands()) commands.register(command);
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    set -- -a -b -c tail extra
    getopts abc option; args "$option"
    shift; OPTIND=1
    getopts bc option; args "$option"
    getopts bc option; args "$option"
    set -- drop -x $'\\377' -x $'\\376' tail
    shift; OPTIND=1
    while getopts x: option; do printf '<%s>' "$OPTARG"; done
    getopts x: option -x explicit; args "$?"
  `);
  assert.deepEqual([...result.stdoutBytes], [...new TextEncoder().encode('["a"]["b"]["c"]'), 60, 255, 62, 60, 254, 62, ...new TextEncoder().encode('["1"]')]);
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});
