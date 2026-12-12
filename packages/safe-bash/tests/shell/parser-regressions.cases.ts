import { mkdirFusePath, readFuseFile, statFusePath } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { test } from "node:test";
import { parseShell, ShellSyntaxError } from "../../src/shell/index.js";
import { setup } from "./helpers.js";
import { basicCommands, printfCommand } from "../../src/commands/basic.js";
import { streamCommands } from "../../src/commands/streams.js";
import { recordedNative } from "../helpers/recorded-native.js";

for (const opening of ["((", "( ("]) test(`nested subshell file effects with ${opening}`, async () => {
  const { shell, fs } = setup({ cwd: "/work" });
  await mkdirFusePath(fs, "/work");
  shell.register(printfCommand);
  shell.register(streamCommands().find(command => command.name === "cat")!);
  try {
    const result = await shell.exec(`${opening}printf inner > inner.txt); printf outer > outer.txt)\ncat inner.txt outer.txt`);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "innerouter");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/inner.txt")), "inner");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/outer.txt")), "outer");
  } finally { await shell.dispose(); }
});

for (const [source, expected] of [
  ["((say inner) )", "inner\n"],
  ["(((say inner); say middle); say outer)", "inner\nmiddle\nouter\n"],
  ['value=parent; ((value=inner; say "$value"); value=outer; say "$value"); say "$value"', "inner\nouter\nparent\n"],
  ["f() { ((say inner); say outer); }; f", "inner\nouter\n"],
  ["((say inner); say outer) | pass", "inner\nouter\n"],
  ["((say inner); say outer) > /result; pass < /result", "inner\nouter\n"],
  ["((say '))'); say outer)", "))\nouter\n"],
  ['((say "(("); say outer)', "((\nouter\n"],
  ["((say \\( ); say outer)", "(\nouter\n"],
  ["((say $'\\x28'); say outer)", "(\nouter\n"],
  ["((say `say '('`); say outer)", "(\nouter\n"],
  ['((say "$(say "))")"); say outer)', "))\nouter\n"],
  ["((say $'\\'((('); say outer)", "'(((\nouter\n"],
  ['((say "\\"))"); say outer)', '"))\nouter\n'],
] as const) test(`adjacent subshell syntax: ${source}`, async () => {
  const { shell } = setup();
  try {
    const result = await shell.exec(source);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, expected);
  } finally { await shell.dispose(); }
});

test("paired arithmetic delimiters retain expression effects and deferred failures", async () => {
  const { shell } = setup();
  try {
    const result = await shell.exec('value=1; ((value += (2 * 3))); say "$value:$?"; ((value++)); say "$value:$?"; ((0)); say "$?"');
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "7:0\n8:0\n1\n");
    const invalid = await shell.exec("say before; ((say inner)); say after");
    assert.equal(invalid.stdout, "before\nafter\n");
    assert.equal(invalid.exitCode, 0);
    assert.ok(invalid.stderr.includes("arithmetic syntax error in expression"));
    const incomplete = await shell.exec("((1 +");
    assert.equal(incomplete.exitCode, 2);
    assert.equal(incomplete.stdout, "");
    assert.equal(incomplete.stderr, "shell: Unterminated arithmetic expression at offset 2\n");
  } finally { await shell.dispose(); }
});

test("non-shell whitespace remains literal and never stalls tokenization", { timeout: 1000 }, async () => {
  const { shell } = setup();
  for (const whitespace of ["\u00a0", "\v", "\r", "\f", "\u2028", "\u2029", "\ufeff"]) {
    assert.doesNotThrow(() => parseShell(`args a${whitespace}b`));
    assert.deepEqual(JSON.parse((await shell.exec(`args a${whitespace}b`)).stdout), [`a${whitespace}b`]);
  }
});

test("continuations preserve keyword, operator and descriptor recognition", async () => {
  const { shell, fs } = setup();
  assert.equal((await shell.exec("i\\\nf true; th\\\nen say yes; f\\\ni")).stdout, "yes\n");
  assert.equal((await shell.exec("true |\\\n| say no; false &\\\n& say no; say yes")).stdout, "yes\n");
  const result = await shell.exec("both 2\\\n>errors");
  assert.equal(result.stdout, "out\n");
  assert.equal(result.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/errors")), "err\n");
  assert.equal((await shell.exec("args 'a\\\nb' \"c\\\nd\" e\\\nf")).stdout, '["a\\\\\\nb","cd","ef"]');
});

for (const form of ["backtick", "dollar-parenthesis"] as const) {
  for (const quoted of [false, true]) {
    for (const [backslashes, backtickValue] of [[1, "ab"], [2, "a\\\nb"], [3, "a\\b"]] as const) test(`${form} single-quoted continuation: quoted=${quoted}, backslashes=${backslashes}`, async () => {
      const value = `a${"\\".repeat(backslashes)}\nb`;
      const body = `printf %s '${value}'`;
      const substitution = form === "backtick" ? `\`${body}\`` : `$(${body})`;
      const source = quoted ? `printf '<%s>\\n' "${substitution}"` : `value=${substitution}; printf '<%s>\\n' "$value"`;
      const expected = form === "backtick" ? backtickValue : value;
      const native = recordedNative(import.meta.url, 0, "bash", ["--noprofile", "--norc", "-c", source], { encoding: "utf8", env: { LC_ALL: "C" } });
      assert.equal(native.status, 0);
      assert.equal(native.stderr, "");
      assert.equal(native.stdout, `<${expected}>\n`);
      const { shell } = setup();
      shell.register(printfCommand);
      try {
        const result = await shell.exec(source);
        assert.equal(result.exitCode, native.status);
        assert.equal(result.stderr, native.stderr);
        assert.equal(result.stdout, native.stdout);
      } finally { await shell.dispose(); }
    });
  }
}

test("misplaced negation and unsupported expansion syntax reject before effects", async () => {
  for (const source of ["say touched; true | ! false", "say touched; args $'unterminated", 'say touched; args $"text"', "say touched; args $$ $! $-"]) {
    const { shell } = setup();
    assert.throws(() => parseShell(source), ShellSyntaxError);
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 2, source);
    assert.equal(result.stdout, "", source);
  }
  assert.equal((await setup().shell.exec("! ! true")).exitCode, 0);
  assert.equal((await setup().shell.exec("! ! false")).exitCode, 1);
  assert.equal((await setup().shell.exec("args ! '$$' \\$!")).stdout, '["!","$$","$!"]');
  const arithmetic = await setup().shell.exec("say touched; args $((1 constructor 2))");
  assert.equal(arithmetic.exitCode, 1);
  assert.equal(arithmetic.stdout, "touched\n");
  assert.match(arithmetic.stderr, /arithmetic syntax error in expression/u);
});

test("parameter alternates inherit outer double-quote rules", async () => {
  const { shell } = setup();
  assert.equal((await shell.exec('args "${missing:-\'hello\'}" ${missing:-\'hello world\'}')).stdout, '["\'hello\'","hello world"]');
  assert.equal((await shell.exec('args "${missing:-a\'b\'c}" "${missing:-${other:-\'nested\'}}"')).stdout, '["a\'b\'c","\'nested\'"]');
});

for (const [source, expected] of [
  ["unset x; echo \"${x:-'}'}\" \"${x:-'a}b'}\"", "'}' 'a}b'\n"],
  ["unset x; y=value; printf '%s\\n' \"${x:-'$y}'}\"", "'value}'\n"],
  ["unset x; printf '%s\\n' \"${x:-'$(printf inner)}'}\"", "'inner}'\n"],
  ["unset x; printf '%s\\n' \"${x:-${y:-'nested}word'}}\"", "'nested}word'\n"],
  ["x=set; printf '%s\\n' \"${x:-'unused}word'}\"", "set\n"],
  ["unset x; printf '%s\\n' ${x:-'a}b'}", "a}b\n"],
  ["x=set; printf '%s\\n' \"${x:+'a}b'}\"", "'a}b'\n"],
  ["unset x; printf '%s\\n' \"${x:='a}b'}\" \"$x\"", "'a}b'\n'a}b'\n"],
] as const) test(`single quotes protect parameter alternate closing braces: ${source}`, async () => {
  const { shell } = setup();
  for (const command of basicCommands()) shell.register(command);
  try {
    const result = await shell.exec(source);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, expected);
  } finally { await shell.dispose(); }
});

test("double-quoted parameter alternates require matching single quotes", () => {
  assert.throws(() => parseShell('echo "${x:-it\'s}"'), ShellSyntaxError);
});

const compoundCommands = [
  "(true)",
  "((1))",
  "{ true; }",
  "if true; then true; fi",
  "while false; do true; done",
  "until true; do true; done",
  "for item in once; do true; done",
  "fn() { true; }",
];

test("compound commands require separators before quoted and expanded words without effects", async () => {
  for (const compound of compoundCommands) {
    for (const word of ['"say"', "'say'", '""', "$COMMAND", '"$COMMAND"', "${COMMAND}", "$(say say)", "`say say`"]) {
      const { shell, fs, commands } = setup({ env: { COMMAND: "say" } });
      let calls = 0;
      commands.register({ name: "mark", execute() { calls++; return { exitCode: 0 }; } });
      const source = `mark > /effect; ${compound} ${word} nope`;
      assert.throws(() => parseShell(source), ShellSyntaxError, source);
      const result = await shell.exec(source);
      assert.equal(result.exitCode, 2, source);
      assert.equal(result.stdout, "", source);
      assert.match(result.stderr, /Expected command separator/u, source);
      assert.equal(calls, 0, source);
      await assert.rejects(() => statFusePath(fs, "/effect"), { code: "ENOENT" }, source);
    }
  }
});

test("missing compound separators reject recursively in skipped branches and functions", async () => {
  for (const invalid of ['(true) "say" nope', "((1)) $COMMAND nope"]) {
    for (const nested of [`false && { ${invalid}; }`, `fn() { ${invalid}; }`, `args $(${invalid})`]) {
      const { shell, fs } = setup({ env: { COMMAND: "say" } });
      const source = `say touched; say touched > /effect; ${nested}`;
      assert.throws(() => parseShell(source), ShellSyntaxError, source);
      const result = await shell.exec(source);
      assert.equal(result.exitCode, 2, source);
      assert.equal(result.stdout, "", source);
      await assert.rejects(() => statFusePath(fs, "/effect"), { code: "ENOENT" }, source);
    }
  }
});

test("compound commands still accept separators, list operators, closing parentheses and EOF", async () => {
  for (const compound of compoundCommands) {
    assert.doesNotThrow(() => parseShell(compound), compound);
    assert.doesNotThrow(() => parseShell(`(${compound})`), compound);
    for (const separator of [";", "\n", "&&", "|"]) {
      const source = `${compound} ${separator} "say" yes`;
      const result = await setup().shell.exec(source);
      assert.equal(result.exitCode, 0, source);
      assert.equal(result.stdout, "yes\n", source);
    }
    const source = `${compound} || "say" no`;
    const result = await setup().shell.exec(source);
    assert.equal(result.exitCode, 0, source);
    assert.equal(result.stdout, "", source);
  }
});
