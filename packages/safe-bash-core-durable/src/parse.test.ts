import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { CommandRegistry } from "safe-bash-contracts";
import { DurableExecution } from "./index.js";

test("quotes, splitting, escapes and comments preserve shell argument boundaries", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const fixtures: [string, string[]][] = [
    ['record "" \'\' a" b"c a\\ b', ["", "", "a bc", "a b"]],
    ['x=" a b "; record pre${x}post "$x" $absent', ["pre", "a", "b", "post", " a b "]],
    ['record a#b # comment\n', ["a#b"]],
    ['record "x\\qy" \\$HOME \\\nnext', ["x\\qy", "$HOME", "next"]],
    ['record "$" \'$(literal)\' "*" \'~\'', ["$", "$(literal)", "*", "~"]],
    ['__proto__=safe; record "$__proto__"', ["safe"]],
  ];
  for (const [source, expected] of fixtures) {
    const execution = new DurableExecution(source, { commands, fs });
    assert.equal((await execution.run()).exitCode, 0);
    assert.deepEqual(rows.at(-1), expected, source);
  }
  await fs.destroy();
});

test("temporary assignments are exported only to their command and do not change argument expansion", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: { args: string[]; env: Record<string, string> }[] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => {
    calls.push({ args: [...context.args], env: { ...context.env } }); return { exitCode: 0 };
  } }]);
  const execution = new DurableExecution('x=old; x=new y="$x" record "$x"; record "$x"', { commands, fs });
  await execution.run();
  assert.deepEqual(calls, [
    { args: ["old"], env: { x: "new", y: "new" } },
    { args: ["old"], env: {} },
  ]);
  await fs.destroy();
});

test("negation and left-associative conditional lists retain status", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([
    { name: "ok", execute: () => ({ exitCode: 0 }) },
    { name: "fail", execute: () => ({ exitCode: 9 }) },
  ]);
  for (const [source, expected] of [["! ok", 1], ["! fail", 0], ["ok || fail && fail", 9], ["fail && ok || ok", 0]] as const) {
    assert.equal((await new DurableExecution(source, { commands, fs }).run()).exitCode, expected);
  }
  await fs.destroy();
});

test("syntax errors and unsupported expansions are rejected rather than approximated", () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  for (const source of ["record; ; record", "record &&", "record 'unclosed",
    'a=(one; two)', 'a=(one & two)', 'a=(one | two)', 'a=([0]=x;)', 'a=(unclosed']) {
    assert.throws(() => new DurableExecution(source, { commands, fs }), SyntaxError, source);
  }
});

test("array assignments parse without effects while bracket patterns remain ordinary words", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { effects++; rows.push([...context.args]); return { exitCode: 0 }; } }]);
  try {
    for (const assignment of ['a[0]=value', 'a[0]+=value', 'a[1 + 2]=value', 'a["key"]=value', 'a[$(record)]=value', 'a[b[0]]=value', "a[$(record '[')]=value", 'a[${key:-0}]=value', 'a\\\n[0]=value', 'a[0]\\\n=value']) {
      assert.doesNotThrow(() => new DurableExecution('record before; prefix=yes >/out ' + assignment + '; record after', { commands, fs }), assignment);
    }
    assert.equal(effects, 0);
    const source = 'record a[0]=value "a[0]=value"; for item in a[0]=value; do record "$item"; done';
    let execution = new DurableExecution(source, { commands, fs });
    for (let index = 0; index < 60; index++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['a[0]=value', 'a[0]=value'], ['a[0]=value']]);
    for (const source of ['a"[0]"=value', 'a[0]\\=value', 'a[0]', 'a[0]/record', 'a[']) {
      assert.doesNotThrow(() => new DurableExecution(source, { commands, fs }), source);
    }
  } finally { await fs.destroy(); }
});

test("continued assignment and function names keep their lexical meaning across restore", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'emit', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode('value')); return { exitCode: 0 }; } },
  ]);
  const source = 'na\\\nme=first; record "$name"; name\\\n=$(emit); name="$name-tail" record "$name"; export ex\\\nported="a b*"; record "$exported"; for it\\\nem in one; do record "$item"; done; f\\\noo() { record fn; }; foo';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(effects, 1);
    assert.equal(execution.result.stderr.length, 0);
    assert.deepEqual(rows, [['first'], ['value'], ['a b*'], ['one'], ['fn']]);
    for (const source of ['x\\=value', 'x"y"=value', "x'='value"]) {
      const result = await new DurableExecution(source, { commands, fs }).run();
      assert.equal(result.exitCode, 127, source);
    }
  } finally { await fs.destroy(); }
});
