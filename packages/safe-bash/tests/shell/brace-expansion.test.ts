import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { test } from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { filesystemCommands } from "../../src/commands/filesystem.js";
import { ShellLimitError } from "../../src/shell/types.js";
import type { ShellCommandContext } from "../../src/shell/types.js";
import { ParseBudget } from "../../src/shell/parse-budget.js";
import { expansionSpellings, hereDocumentWords, parseShellUnit } from "../../src/shell/parser.js";
import { setup } from "./helpers.js";

for (const range of ["1..5", "5..1", "a..e", "e..a"]) {
  for (const stride of ["-9223372036854775808", "-9223372036854775807", "9223372036854775807", "9223372036854775808"]) {
    test(`brace range signed stride boundary: {${range}..${stride}}`, async context => {
      const { shell } = setup();
      context.after(() => shell.dispose());
      const expression = `{${range}..${stride}}`;
      const result = await shell.exec(`args ${expression}`);
      const expected = stride.endsWith("8") ? expression : range.split("..")[0];
      assert.equal(result.stdout, JSON.stringify([expected]));
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
    });
  }
}

for (const [pattern, expected] of [["@(a){1..2}", ["a1"]], ["!(a){1..2}", ["b1"]], ["+(a){1..2}", ["a1"]]] as const) {
  for (const loop of [false, true]) test(`brace ranges preserve extglob expansion: ${pattern}, loop=${loop}`, async context => {
    const { shell, fs } = setup();
    context.after(() => shell.dispose());
    await writeFuseFile(fs, "/a1", new Uint8Array());
    await writeFuseFile(fs, "/b1", new Uint8Array());
    const result = await shell.exec(`shopt -s extglob nullglob\n${loop ? `for i in ${pattern}; do args "$i"; done` : `args ${pattern}`}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, JSON.stringify(expected));
  });
}

for (const [source, expected] of [
  ["args pre{a,b}post", ["preapost", "prebpost"]],
  ["set -- file{a},b}.txt; args \"$#\" \"$@\"", ["2", "filea}.txt", "fileb.txt"]],
  ["args pre{a}},b}{1,2}post", ["prea}}1post", "prea}}2post", "preb1post", "preb2post"]],
  ["args {x,{a},b}} {{a}x},b}", ["x}", "{a}}", "b}", "{a}x}", "b"]],
  ["args file{a,b}.txt file{a}.txt 'file{a},b}.txt' file{a\\},b}.txt", ["filea.txt", "fileb.txt", "file{a}.txt", "file{a},b}.txt", "filea}.txt", "fileb.txt"]],
  ["args {a},b {a}x{b,c} {1..2},b} {1..x},b} {a..},b}", ["{a},b", "{a}xb", "{a}xc", "1,b}", "2,b}", "{1..x},b}", "a..}", "b"]],
  ["unset v; args {a,${v:-{x,y}}}", ["a", "{x,y}"]],
  ["unset v; args {a,${v:-x}}", ["a", "x"]],
  ['unset v; args {a,"${v:-{x,y}}"}', ["a", "{x,y}"]],
  ["v=set; args {a,${v:-{x,y}}}", ["a", "set}"]],
  ["args {1..5..2} {e..a..2} {-02..2}", ["1", "3", "5", "e", "c", "a", "-02", "-01", "000", "001", "002"]],
  ["args {a,{b,c}}{1,2}", ["a1", "a2", "b1", "b2", "c1", "c2"]],
  ["args '{a,b}' \\{a,b\\} {a\\,b,c} {a,\"b c\"}", ["{a,b}", "{a,b}", "a,b", "c", "a", "b c"]],
  ["value='{a,b}'; args $value $(say '{c,d}') ${missing:-{e,f}}", ["{a,b}", "{c,d}", "{e,f}"]],
  ["HOME=/home/test; args {~,~/src} {$HOME,tail}", ["/home/test", "/home/test/src", "/home/test", "tail"]],
  ["args {1..x} {a} {{a,b}} {a,b", ["{1..x}", "{a}", "{a}", "{b}", "{a,b"]],
  ["set +B; args {a,b}; set -o braceexpand; args {a,b}", ["{a,b}"]],
] as const) {
  test(`brace expansion: ${source}`, async () => {
    const { shell } = setup();
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, source.startsWith("set +B") ? '["{a,b}"]["a","b"]' : JSON.stringify(expected));
  });
}

test("brace expansion duplicates substitutions before executing them", async () => {
  const { shell } = setup();
  const result = await shell.exec("args {a,b}$(err called; say value)");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, '["avalue","bvalue"]');
  assert.equal(result.stderr, "called\ncalled\n");
});

test("brace expansion preserves opaque byte parts", async () => {
  const { shell, commands } = setup();
  for (const command of basicCommands()) if (command.name === "printf") commands.register(command);
  const result = await shell.exec("printf '%s' {a,b}$'\\xff'");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.stdoutBytes, Uint8Array.of(97, 255, 98, 255));
});

test("brace expansion admits the product before substitutions and dispatch", async () => {
  let calls = 0;
  const { shell, commands } = setup({ limits: { maxExpansionFields: 16 } });
  commands.register({ name: "observe", execute() { calls++; return { exitCode: 0 }; } });
  await assert.rejects(shell.exec("args {1..5}{a..e}$(observe)"), (error: unknown) => error instanceof ShellLimitError && error.limit === "maxExpansionFields");
  assert.equal(calls, 0);
});

test("brace expansion drives filesystem workflows and precedes pathname expansion", async () => {
  const { shell, commands, fs } = setup();
  for (const command of filesystemCommands()) commands.register(command);
  for (const command of basicCommands()) if (command.name === "echo") commands.register(command);
  const result = await shell.exec("mkdir /{left,right}; touch /left/{a,b}.txt; mv /left/{a,b}.txt /right; args /{left,right}/*.txt; echo {done,ready}");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, '["/left/*.txt","/right/a.txt","/right/b.txt"]done ready\n');
  assert.deepEqual((await readFuseDirectory(fs, "/right")).map(entry => new TextDecoder().decode(entry.name)), ["a.txt", "b.txt"]);
  assert.deepEqual(await readFuseDirectory(fs, "/left"), []);
});

test("literal argv invocation never performs shell brace expansion", async () => {
  const { shell, commands } = setup();
  commands.register({ name: "literal", execute(context) { return (context as ShellCommandContext).invoke("args", ["{a,b}"]); } });
  const result = await shell.exec("literal");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '["{a,b}"]');
});

test("ambiguous brace redirects have no file effects", async () => {
  const { shell, fs } = setup();
  const result = await shell.exec("say value >{left,right}");
  assert.equal(result.exitCode, 1);
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

test("here-document operands omit unused brace provenance and its parse charge", () => {
  for (const [body, units] of [["${value}", 3], ['${value:-"quoted"}', 5]] as const) {
    const budget = new ParseBudget(units);
    const words = [...hereDocumentWords({ delimiter: "END", quoted: false, stripTabs: false, offset: 0, body, endLine: 1, depth: 0 }, 1, false, [], budget)];
    assert.equal(words.length, 1);
    const part = words[0]!.parts[0]!;
    assert.equal(expansionSpellings.has(part), false);
    if (part.kind === "variable" && part.alternate) for (const operand of part.alternate.parts) assert.equal(expansionSpellings.has(operand), false);
    assert.throws(() => budget.admit(), error => error instanceof ShellLimitError && error.limit === "maxParseUnits");
  }
});

test("brace-consuming words still admit their required lexical provenance", () => {
  const source = 'args {Y..c..3}"$value"';
  assert.throws(() => parseShellUnit(source, 0, false, new ParseBudget(23)), error => error instanceof ShellLimitError && error.limit === "maxParseUnits");
  const budget = new ParseBudget(24);
  const { script } = parseShellUnit(source, 0, false, budget);
  const command = script.lists[0]!.pipelines[0]!.commands[0]!;
  assert.equal(command.kind, "simple");
  if (command.kind !== "simple") throw new Error("Expected simple command");
  const parts = command.words[1]!.parts;
  assert.equal(expansionSpellings.has(parts[1]!), true);
  assert.equal(expansionSpellings.has(parts[2]!), true);
  assert.throws(() => budget.admit(), error => error instanceof ShellLimitError && error.limit === "maxParseUnits");
});

test("commands nested inside here-documents retain brace-consuming provenance", () => {
  const body = '$(args {Y..c..3}"$value")';
  const words = [...hereDocumentWords({ delimiter: "END", quoted: false, stripTabs: false, offset: 0, body, endLine: 1, depth: 0 }, 1, false, [], new ParseBudget(64))];
  const part = words[0]!.parts[0]!;
  assert.equal(expansionSpellings.has(part), false);
  assert.equal(part.kind, "substitution");
  if (part.kind !== "substitution") throw new Error("Expected command substitution");
  const command = part.script.lists[0]!.pipelines[0]!.commands[0]!;
  assert.equal(command.kind, "simple");
  if (command.kind !== "simple") throw new Error("Expected simple command");
  for (const nested of command.words[1]!.parts.slice(1)) assert.equal(expansionSpellings.has(nested), true);
});
