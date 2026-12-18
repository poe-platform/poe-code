import assert from "node:assert/strict";
import { test } from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { Runtime } from "../../src/shell/runtime.js";
import { setup } from "./helpers.js";

test("repeated scalar length expansions measure each unchanged value once", async context => {
  const value = "é🙂".repeat(64);
  const { shell } = setup({ env: { x: value, LC_ALL: "C.UTF-8" } });
  context.after(() => shell.dispose());
  const codePointAt = String.prototype.codePointAt;
  let measurements = 0;
  context.mock.method(String.prototype, "codePointAt", function (this: string, position: number) {
    if (position === 0 && this === value) measurements++;
    return codePointAt.call(this, position);
  });
  const result = await shell.exec('for i in 1 2 3; do a=${#x}; b=${#x}; done; say "$a:$b"');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "128:128\n");
  assert.equal(measurements, 1);
});

test("optimized scalar length loops reuse the same measurement", async context => {
  const value = "é🙂".repeat(64);
  const { shell } = setup({ env: { x: value, LC_ALL: "C.UTF-8" } });
  context.after(() => shell.dispose());
  const asynchronous = context.mock.method(Runtime.prototype, "valueLength");
  const synchronous = context.mock.method(Runtime.prototype, "syncStringLength");
  const result = await shell.exec('for i in 1 2 3; do a=${#x}; b=${#x}; done; say "$a:$b"');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "128:128\n");
  const measurements = [...asynchronous.mock.calls, ...synchronous.mock.calls].filter(call => call.arguments[0] === value);
  assert.equal(measurements.length, 1);
});

test("scalar measurements survive interleaved reads and locale switches until reassignment", async context => {
  const values = ["é🙂", "界a", "🙂é界"];
  const { shell } = setup({ env: { x: values[0]!, y: values[1]!, LC_ALL: "C.UTF-8" } });
  context.after(() => shell.dispose());
  const codePointAt = String.prototype.codePointAt;
  const measurements = new Map<string, number>();
  context.mock.method(String.prototype, "codePointAt", function (this: string, position: number) {
    if (position === 0 && values.includes(this)) measurements.set(this, (measurements.get(this) ?? 0) + 1);
    return codePointAt.call(this, position);
  });
  const result = await shell.exec(`
    say "\${#x}:\${#y}"
    LC_ALL=C; say "\${#x}:\${#y}"
    LC_ALL=C.UTF-8; say "\${#x}:\${#y}"
    x='🙂é界'; say "\${#x}:\${#x}"
    LC_ALL=C; say "\${#x}:\${#y}"
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "2:2\n6:4\n2:2\n3:3\n9:4\n");
  assert.deepEqual([...measurements], values.map(value => [value, 1]));
});

test("replaced scalar measurements release their finite allocation budget", async context => {
  const { shell } = setup({ env: { LC_ALL: "C.UTF-8" } });
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    for ((i=0; i<100; i++)); do
      x=é; a=\${#x}; x=longer; b=\${#x}; unset x
    done
    say "$a:$b"
  `, { limits: { maxExpansionBytes: 65536, maxExpansionFields: 16 } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "1:6\n");
  const next = await shell.exec('x=abc; say "${#x}"');
  assert.equal(next.exitCode, 0, next.stderr);
  assert.equal(next.stdout, "3\n");
});

for (const [source, expected] of [
  ['x=abcd; a=${#x}; x+=é; say "$a:${#x}"; unset x; say "${#x}"; x=q; say "${#x}"', "4:5\n0\n1\n"],
  ['x=outer; a=${#x}; f() { local x=é; say "${#x}"; x=inner; say "${#x}"; }; f; say "${#x}"', "1\n5\n5\n"],
  ['x=outer; a=${#x}; (x=é; say "${#x}"); say "${#x}"', "1\n5\n"],
  ['x=abcd; a=${#x}; printf -v x "%s" é; say "${#x}"; read -r x <<< longer; say "${#x}"', "1\n6\n"],
  ['x=9; a=${#x}; for ((i=0; i<3; i++)); do ((x++)); done; say "${#x}"', "2\n"],
  ['x=scalar; a=${#x}; x=(é); say "${#x}"; x[0]=longer; say "${#x}"', "1\n6\n"],
  ['x=é; declare -n ref=x; say "${#ref}"; x=longer; say "${#ref}"', "1\n6\n"],
  ["x=$'é\\xff🙂'; say \"${#x}:${#x}\"; LC_ALL=C; say \"${#x}\"; LC_ALL=C.UTF-8; say \"${#x}\"; x=$'a\\xff'; say \"${#x}\"", "3:3\n7\n3\n2\n"],
] as const) {
  test(`scalar length cache follows binding changes: ${source}`, async context => {
    const { shell } = setup({ env: { LC_ALL: "C.UTF-8" } });
    for (const command of basicCommands()) shell.commands.register(command);
    context.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  });
}
