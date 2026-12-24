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
  for (const source of ["record; ; record", "record &&", "record 'unclosed", "record ${x:-fallback}", "record $0", "record $'text'", "x+=value", "record foo{bar,baz}"]) {
    assert.throws(() => new DurableExecution(source, { commands, fs }), SyntaxError, source);
  }
});

test("word splitting refuses a custom IFS until its semantics are implemented", async () => {
  const fs = createMemoryFuseFileSystem();
  let calls = 0;
  const commands = new CommandRegistry([{ name: "record", execute: () => { calls++; return { exitCode: 0 }; } }]);
  const execution = new DurableExecution('IFS=:; x=a:b; record $x', { commands, fs });
  await assert.rejects(execution.run(), /unsupported.*IFS/i);
  assert.equal(calls, 0);
  await fs.destroy();
});
