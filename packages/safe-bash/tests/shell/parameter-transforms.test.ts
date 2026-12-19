import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";


import assert from "node:assert/strict";
import test from "node:test";
import { getCommandArguments, writeText } from "../../src/contracts/index.js";
import { setup } from "./helpers.js";
import { transformParameter } from "../../src/shell/parameter-transforms.js";
import { shellValueBytes, type ValueAllocation } from "../../src/contracts/value.js";
import { trimParameter } from "../../src/shell/parameter-trim.js";
import { Shell, ShellLimitError } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { basicCommands, printfCommand } from "../../src/commands/basic.js";
import { CommandRegistry } from "../../src/contracts/index.js";

const cases: readonly [string, string[]][] = [
  // Recorded GNU Bash 5.3.20 controls: scalar k and K quote identically; array k keeps fields.
  ['value="hello world"; args "${value@k}" "${value@K}"', ["'hello world'", "'hello world'"]],
  ['value=; args "${value@k}" "${value@K}"', ["''", "''"]],
  ["value=\"it's fine\"; args \"${value@k}\" \"${value@K}\"", ["'it'\\''s fine'", "'it'\\''s fine'"]],
  ["value=$'line1\\nline2'; args \"${value@k}\" \"${value@K}\"", ["$'line1\\nline2'", "$'line1\\nline2'"]],
  ['unset value; args "${value@k}" "${value@K}"', ["", ""]],
  ['values=([2]="two words" [7]=""); args "${values[@]@k}" "${values[*]@k}"', ["2", "two words", "7", "", "2 two words 7 "]],
  ['values=([2]="two words" [7]=""); args "${values[@]@K}" "${values[*]@K}"', ['2 "two words" 7 ""', '2 "two words" 7 ""']],
  [String.raw`export value='$(echo injected) $HOME ` + "`echo injected`" + String.raw` "quoted" \ slash'; dump="${"$"}{value@A}"; unset value; eval "$dump"; args "$value"`, ['$(echo injected) $HOME `echo injected` "quoted" \\ slash']],
  [String.raw`export value=$'line1\nline2\t\r'; dump="${"$"}{value@A}"; unset value; eval "$dump"; args "$value"`, ["line1\nline2\t\r"]],
  [String.raw`arr=([2]='$(echo injected) $HOME' [5]=$'line1\nline2\t\r' [8]=''); dump="${"$"}{arr[@]@A}"; unset arr; eval "$dump"; args "${"$"}{arr[2]}" "${"$"}{arr[5]}" "${"$"}{arr[8]}"`, ['$(echo injected) $HOME', "line1\nline2\t\r", ""]],
  [String.raw`declare -A arr; key=$'$(echo injected)\nkey'; arr[$key]=$'value\t$(echo injected)'; dump="${"$"}{arr[@]@A}"; unset arr; eval "$dump"; args "${"$"}{arr[$key]}"`, ["value\t$(echo injected)"]],
  [String.raw`arr=('$(echo injected) $HOME' $'line1\nline2'); dump="${"$"}{arr[@]@K}"; eval "args $dump"`, ["0", '$(echo injected) $HOME', "1", "line1\nline2"]],
  [String.raw`value='$(echo injected)'; dump="${"$"}{value[@]@K}"; eval "args $dump"`, ['$(echo injected)']],
  [String.raw`declare -A arr; key=$'$(echo injected)\nkey'; arr[$key]=$'value\t$(echo injected)'; dump="${"$"}{arr[@]@K}"; eval "args $dump"`, ["$(echo injected)\nkey", "value\t$(echo injected)"]],
  [String.raw`SECRET=leaked; value='\$SECRET'; args "` + '${value@P}"', ["$SECRET"]],
  [String.raw`value='\$(echo PWNED)'; args "` + '${value@P}"', ["$(echo PWNED)"]],
  [String.raw`value='\$((1 + 2))'; args "` + '${value@P}"', ["$((1 + 2))"]],
  [String.raw`value='\\n|\\t|\\r|\\a|\\e|\\E'; args "` + '${value@P}"', [String.raw`\n|\t|\r|\a|\e|\E`]],
  [String.raw`SECRET=leaked; value='\\$SECRET'; args "` + '${value@P}"', ["$SECRET"]],
  [String.raw`value='a\nb\rc\ad\ee\E'; args "` + '${value@P}"', ["a\nb\rc\x07d\x1be\x1b"]],
  [String.raw`SECRET=expanded; value='$SECRET:$(say command):$((1 + 2))'; args "` + '${value@P}"', ["expanded:command:3"]],
  ['declare -A map; map[foo]=hELLo; args "${map[foo]^}" "${map[foo]^^}" "${map[foo],}" "${map[foo],,}" "${map[foo]@Q}"', ["HELLo", "HELLO", "hELLo", "hello", "'hELLo'"]],
  ["declare -A map; map[1]='a\\nb'; args \"${map[1]^^}\" \"${map[1]@Q}\" \"${map[1]@E}\"", [String.raw`A\NB`, String.raw`'a\nb'`, "a\nb"]],
  ['declare -A map; map[first]=hello; args "${map[0]@Q}" "${map[0]@E}" "${map[0]^^}"', ["", "", ""]],
  ['declare -A map; map[first]=hello; args ${map[0]@Q} "${map[first]@Q}"', ["'hello'"]],
  ['a=([3]=present [4]=""); args "${a[0]@Q}" "${a[4]@Q}" "${a[3]@Q}" "${missing[0]@Q}"', ["", "''", "'present'", ""]],
  ['a=([3]=present [4]=""); args ${a[0]@Q} ${a[4]@Q} ${a[3]@Q} ${missing[0]@Q}', ["''", "'present'"]],
  ['value=hello; args "${value[0]@Q}" "${value[1]@Q}"', ["'hello'", ""]],
  ['declare -A map; map[empty]=; args "${map[empty]@Q}" "${map[empty]@E}" "${map[empty],,}"', ["''", "", ""]],
  ['values=([1]=present); args "${values[0]@Q}" "${values[0]@E}" "${values[0]^^}"', ["", "", ""]],
  ['values=([0]=); args "${values[0]@Q}" "${values[0]@E}"', ["''", ""]],
  ['args "${missing[0]@Q}" "${missing[1]@Q}"', ["", ""]],
  ['declare -A map; map[0]=hello; key=0; args "${map[$key]@Q}" "${map[$key]^^}"', ["'hello'", "HELLO"]],
  ['value=ab; args "${value^^}" "${value^}"', ["AB", "Ab"]],
  ['value=AB; args "${value,,}" "${value,}"', ["ab", "aB"]],
  ['value=abca; args "${value^^[ac]}" "${value^b}" "${value,,}"', ["AbCA", "abca", "abca"]],
  ['value=abc; pattern="[ab]"; args "${value^^$pattern}" "${value^^"$pattern"}"', ["ABc", "abc"]],
  ['value=; args "${missing^^}" "${value,,}"', ["", ""]],
  ['value="éßİΣ"; args "${value^^}" "${value,,}"', ["ÉßİΣ", "éßiσ"]],
  ['set -- ab CD; args "${@^}" "${*,,}"', ["Ab", "CD", "ab cd"]],
  ['values=(ab cd); args "${values[@]^^}" "${values[*]^}" "${values[1]^^}"', ["AB", "CD", "Ab Cd", "CD"]],
  ['set --; args "${@^^}" "${*,,}"', [""]],
  ['value=abc; args "${value@Q}"', ["'abc'"]],
  ["value=\"a'b\"; args \"${value@Q}\"", ["'a'\\''b'"]],
  ['value=; args "${value@Q}" "${missing@Q}"', ["''", ""]],
  ["value=$'a\\nb\\t\\e'; args \"${value@Q}\"", [String.raw`$'a\nb\t\E'`]],
  ['value="a b"; args ${value@Q}', ["'a", "b'"]],
  ["value='a\\nb\\t'; args \"${value@E}\"", ["a\nb\t"]],
  ["value='a\\cB'; args \"${value@E}\"", ["a\x02"]],
  ["value='a\\0ignored'; args \"${value@E}\"", ["a"]],
  ["value='\\q\\x\\u'; args \"${value@E}\"", [String.raw`\q\x\u`]],
  ["value='\\101\\x42\\u03c0'; args \"${value@E}\"", ["ABπ"]],
  ['set -- "a b" ""; IFS=:; args "${@@K}" "${*@K}"', ["'a b'", "''", "'a b':''"]],
  ['set -- "a b" ""; IFS=:; args "${@@k}" "${*@k}"', ["'a b'", "''", "'a b':''"]],
  ['set --; args "${*@K}" "${*@k}"', ["", ""]],
  ['set -- a b; IFS=:; upper="${@@K}"; lower="${@@k}"; args "$upper" "$lower"', ["'a':'b'", "'a':'b'"]],
  ['set -- abc "a b"; args "${@@Q}"', ["'abc'", "'a b'"]],
  ['set -- abc "a b"; IFS=:; args "${*@Q}"', ["'abc':'a b'"]],
  ['set --; args "${@@Q}" "${*@Q}"', [""]],
  ['values=(abc "a b"); args "${values[@]@Q}"', ["'abc'", "'a b'"]],
  ['values=(set ""); args "${values[4]@Q}" "${values[1]@Q}"', ["", "''"]],
  ['value=set; args "${value[1]@Q}" "${missing[0]@Q}" "${missing[2]@Q}"', ["", "", ""]],
  ["values=('a\\nb' '\\t'); args \"${values[@]@E}\"", ["a\nb", "\t"]],
  ['value=abc; args "${#value}" "${?@Q}" "${#@Q}"', ["3", "'0'", "'0'"]],
  ['set --; args "${@@Q}${*@E}"', []],
  ['set --; args "${@@E}${missing}"', []],
  ['set --; args "${@@Q}""${*@E}"', [""]],
  ['values=(); args "${values[@]@Q}${values[*]@E}"', []],
  ["values=('\\0'); args \"${values[@]@E}\"", [""]],
];

for (const operator of ["K", "k"]) {
  test(`element @${operator} keeps eval arguments scalar and preserves the array`, async context => {
    const { shell, fs } = setup({ env: { LC_ALL: "C" } });
    context.after(() => shell.dispose());
    // Recorded GNU Bash 5.2.21 output and state after the original eval reproduction.
    const result = await shell.exec(`a=(alpha beta gamma); s=\${a[1]@${operator}}; eval "set -- $s"; say "$# $*"; args "$#" "$@" "\${a[@]}" > /state`);
    assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["1 beta\n", "", 0]);
    assert.deepEqual(JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/state"))), ["1", "beta", "alpha", "beta", "gamma"]);
  });

  for (const [source, expected] of [
    ['a=(alpha "two words" ""); args "${a[1]@OP}" "${a[2]@OP}" "${a[9]@OP}" "${a@OP}"', ["'two words'", "''", "", "'alpha'"]],
    ['declare -A a=([first]="two words" [empty]="" [0]=zero); args "${a[first]@OP}" "${a[empty]@OP}" "${a[absent]@OP}" "${a@OP}"', ["'two words'", "''", "", "'zero'"]],
    ['a=([3]=present); args ${a[1]@OP} "${a@OP}"', [""]],
    ['a=(alpha beta gamma); declare -n ref="a[1]"; args "${ref@OP}"', ["'beta'"]],
  ] as const) {
    test(`scalar @${operator} selection: ${source}`, async context => {
      const { shell } = setup({ env: { LC_ALL: "C" } });
      context.after(() => shell.dispose());
      const result = await shell.exec(source.replaceAll("@OP", `@${operator}`));
      assert.deepEqual([JSON.parse(result.stdout), result.stderr, result.exitCode], [expected, "", 0]);
    });
  }

  test(`positional @${operator} preserves quoted arguments and shell state`, async context => {
    const { shell, fs } = setup({ env: { LC_ALL: "C" } });
    context.after(() => shell.dispose());
    shell.register(printfCommand);
    // Recorded GNU Bash 5.2.21 output; transformations must not consume the arguments.
    const result = await shell.exec(`set -- a b; printf '<%s>\\n' "\${@@${operator}}" && args "$#" "$@" > /state`);
    assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["<'a'>\n<'b'>\n", "", 0]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/state")), JSON.stringify(["2", "a", "b"]));
  });

  test(`positional @${operator} preserves an empty argument list`, async context => {
    const { shell, fs } = setup({ env: { LC_ALL: "C" } });
    context.after(() => shell.dispose());
    const result = await shell.exec(`set --; args "\${@@${operator}}" && args "$#" "$@" > /state`);
    assert.deepEqual([JSON.parse(result.stdout), result.stderr, result.exitCode], [[], "", 0]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/state")), JSON.stringify(["0"]));
  });
}

for (const locale of ["C", "C.UTF-8"]) for (const maximumBytes of [4096, Infinity]) {
  test(`case transforms share simple character mappings in ${locale}, limit ${maximumBytes}`, async context => {
    const value = "ᾀßİΣé";
    const { shell } = setup({ env: { LC_ALL: locale, value }, limits: { maxExpansionBytes: maximumBytes } });
    context.after(() => shell.dispose());
    for (const [operator, expected] of [
      ["@U", "ᾈßİΣÉ"], ["@u", "ᾈßİΣé"], ["@L", "ᾀßiσé"],
      ["^^", "ᾈßİΣÉ"], ["^", "ᾈßİΣé"], [",,", "ᾀßiσé"],
      ["^^?", "ᾈßİΣÉ"], [",,?", "ᾀßiσé"],
    ] as const) {
      const result = await shell.exec(`for i in a b; do dump="\${value${operator}}"; done; say "$dump"`);
      assert.deepEqual([result.exitCode, result.stderr, result.stdout], [0, "", (locale === "C" ? value : expected) + "\n"]);
    }
  });
}

for (const maximumBytes of [4096, Infinity]) for (const operator of ["^", "^^", ",", ",,"]) {
  test(`case pattern distinguishes quoted empty from omitted, ${operator}, limit ${maximumBytes}`, async context => {
    const value = operator.startsWith("^") ? "aBcD" : "AbCd";
    const changed = operator === "^" ? "ABcD" : operator === "^^" ? "ABCD" : operator === "," ? "abCd" : "abcd";
    const { shell } = setup({ env: { LC_ALL: "C.UTF-8", value }, limits: { maxExpansionBytes: maximumBytes } });
    context.after(() => shell.dispose());
    for (const [pattern, expected] of [["", changed], ["$pattern", changed], ["$(say)", changed], ['"$pattern"', value], ["''", value], ['""$pattern', value], ['"$(say)"', value]] as const) {
      const result = await shell.exec(`pattern=; for i in a b; do dump="\${value${operator}${pattern}}"; done; args "$dump"`);
      assert.deepEqual([result.exitCode, result.stderr, JSON.parse(result.stdout)], [0, "", [expected]], pattern);
    }
  });
}

test("case transforms preserve invalid bytes and do not transform past the first unit", async context => {
  const { shell } = setup({ env: { LC_ALL: "C.UTF-8" } });
  context.after(() => shell.dispose());
  for (const [operator, last] of [["U", 65], ["u", 97], ["L", 97]] as const) {
    const result = await shell.exec(`value=$'\\377a'; pass <<EOF\n\${value@${operator}}\nEOF`);
    assert.deepEqual([result.exitCode, result.stderr], [0, ""]);
    assert.deepEqual(result.stdoutBytes, Uint8Array.of(255, last, 10));
  }
});

for (const operator of ["A", "K"]) test(`array @${operator} quotes printable shell metacharacters`, async () => {
  const payload = '$(echo injected) $HOME `echo injected` "double" \'single\' \\ backslash';
  const { shell } = setup({ env: { PAYLOAD: payload } });
  try {
    const source = operator === "A"
      ? 'declare -A arr; arr[$PAYLOAD]="$PAYLOAD"; dump="${arr[@]@A}"; unset arr; eval "$dump"; args "${arr[$PAYLOAD]}"'
      : 'declare -A arr; arr[$PAYLOAD]="$PAYLOAD"; dump="${arr[@]@K}"; eval "args $dump"';
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), operator === "A" ? [payload] : [payload, payload]);
  } finally { await shell.dispose(); }
});
for (const [source, expected] of cases) test(`GNU Bash 5.2.37 parameter transforms: ${source}`, async () => {
  const { shell } = setup({ env: { LC_ALL: "C.UTF-8" } });
  try {
    const result = await shell.exec(source);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    assert.deepEqual(JSON.parse(result.stdout), expected);
  } finally { await shell.dispose(); }
});

for (const [source, expected] of [
  ["value=$'a\\377B'; rawargs \"${value^^}\" \"${value,,}\"", ["41ff42", "61ff62"]],
  ["export value=$'a\\377B'; dump=\"${value@A}\"; unset value; eval \"$dump\"; rawargs \"$value\"", ["61ff42"]],
  ["arr=($'a\\377B'); dump=\"${arr[@]@A}\"; unset arr; eval \"$dump\"; rawargs \"${arr[0]}\"", ["61ff42"]],
  ["arr=($'a\\377B'); dump=\"${arr[@]@K}\"; eval \"rawargs $dump\"", ["30", "61ff42"]],
  ["value=$'\\377\\001\\n'; rawargs \"${value@Q}\"", [Buffer.from(String.raw`$'\377\001\n'`).toString("hex")]],
  ["value='\\377z'; rawargs \"${value@E}\"", ["ff7a"]],
  ["value='\\U00110000'; rawargs \"${value@E}\"", ["f4908080"]],
  ["values=('\\377' '\\101'); rawargs \"${values[@]@E}\"", ["ff", "41"]],
  ["declare -A map; map[foo]=$'a\\377B'; rawargs \"${map[foo]^^}\" \"${map[foo],,}\" \"${map[foo]@Q}\"", ["41ff42", "61ff62", Buffer.from(String.raw`$'a\377B'`).toString("hex")]],
] as const) test(`parameter transforms preserve exact bytes: ${source}`, async () => {
  const { shell } = setup({ env: { LC_ALL: "C.UTF-8" } });
  shell.register({ name: "rawargs", async execute(context) {
    const args = getCommandArguments(context);
    await writeText(context.stdout, JSON.stringify(args.values.map((_, index) => Buffer.from(args.bytes(index)!).toString("hex"))));
    return { exitCode: 0 };
  } });
  try {
    const result = await shell.exec(source);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), expected);
  } finally { await shell.dispose(); }
});

test("prompt transforms never execute escaped command substitutions", async () => {
  const { shell } = setup();
  let calls = 0;
  shell.register({ name: "probe", execute() { calls++; return { exitCode: 0 }; } });
  try {
    const result = await shell.exec(String.raw`value='\$(probe)'; args "` + '${value@P}"');
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), ["$(probe)"]);
    assert.equal(calls, 0);
  } finally { await shell.dispose(); }
});

test("associative transforms expand their key exactly once", async () => {
  const { shell } = setup();
  let calls = 0;
  shell.register({ name: "key", async execute({ stdout }) {
    calls++;
    await writeText(stdout, "foo");
    return { exitCode: 0 };
  } });
  try {
    const result = await shell.exec('declare -A map; map[foo]=hello; args "${map[$(key)]@Q}" "${map[$(key)]^^}"');
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), ["'hello'", "HELLO"]);
    assert.equal(calls, 2);
  } finally { await shell.dispose(); }
});

for (const operator of ["@Q", "@E", "^", "^^", ",", ",,"]) test(`associative ${operator} preserves nounset failures`, async () => {
  const { shell } = setup();
  try {
    const result = await shell.exec(`declare -A map; map[first]=hello; set -u; args "\${map[0]${operator}}"`);
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /unbound variable/u);
  } finally { await shell.dispose(); }
});

test("C locale case modification changes only ASCII bytes", async () => {
  const { shell } = setup({ env: { LC_ALL: "C" } });
  try {
    const result = await shell.exec('value="éaÉB"; args "${value^^}" "${value,,}"');
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), ["éAÉB", "éaÉb"]);
  } finally { await shell.dispose(); }
});

test("case modification preserves nounset failures", async () => {
  const { shell } = setup();
  try {
    const result = await shell.exec('set -u; args "${missing^^}"');
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /unbound variable/u);
  } finally { await shell.dispose(); }
});

test("default Shell supports the reported case expansions in virtual scripts", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs, commands: new CommandRegistry(basicCommands()), env: { LC_ALL: "C" } });
  try {
    const source = 'x=ab; printf "%s\\n" "${x^^}"; x=AB; printf "%s\\n" "${x,,}"';
    const inline = await shell.exec(source);
    assert.equal(inline.exitCode, 0);
    assert.equal(inline.stderr, "");
    assert.equal(inline.stdout, "AB\nab\n");
    await writeFuseFile(fs, "/case.sh", Buffer.from(source));
    const script = await shell.exec("bash /case.sh");
    assert.equal(script.exitCode, 0);
    assert.equal(script.stderr, "");
    assert.equal(script.stdout, inline.stdout);
  } finally { await shell.dispose(); }
});

test("case modification admits growing UTF-8 output before allocating it", async () => {
  const reservations: number[] = [];
  const allocation: ValueAllocation = { assertOpen() {}, reserve(bytes) { reservations.push(bytes); return { commit() {}, release() {} }; } };
  const reason = new Error("output byte limit");
  await assert.rejects(trimParameter("ȿ", [], "^^", false, {
    remaining: 10_000, signal: new AbortController().signal, exhausted() { throw reason; }, allocation,
  }, allocation, 2), error => error === reason);
  assert.ok(!reservations.includes(67), "the three-byte result buffer must not be reserved");
});

test("case modification cooperates with live cancellation", async () => {
  const controller = new AbortController();
  const reason = { cancelled: "case modification" };
  const pending = trimParameter("a".repeat(100_000), [], "^^", true, {
    remaining: 10_000_000, signal: controller.signal, exhausted() { assert.fail("unexpected limit"); },
  });
  const timer = setTimeout(() => controller.abort(reason), 0);
  try { await assert.rejects(pending, error => error === reason); }
  finally { clearTimeout(timer); }
});

for (const operator of ["Z", "Q:-x"]) test(`unimplemented parameter transform remains refused: @${operator}`, async () => {
  const { shell } = setup();
  try { assert.equal((await shell.exec(`value=x; args "\${value@${operator}}"`)).exitCode, 2); }
  finally { await shell.dispose(); }
});

for (const redirect of ['<<< "${value@E}"', '<<EOF\n${value@E}\nEOF']) test(`raw transform bytes survive inline input: ${redirect}`, async () => {
  const { shell } = setup();
  try {
    const result = await shell.exec(`value='\\377'; pass ${redirect}`);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.stdoutBytes, Uint8Array.of(255, 10));
  } finally { await shell.dispose(); }
});

for (const raw of [false, true]) test(`large inline tail uses linear retained storage after ${raw ? "raw" : "plain"} prefix`, async () => {
  const { shell } = setup();
  const tail = "a".repeat(200_000);
  try {
    const result = await shell.exec(`value='\\377'; pass <<EOF\n${raw ? "${value@E}" : "x"}${tail}\nEOF`);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    const expected = Buffer.concat([Uint8Array.of(raw ? 255 : 120), Buffer.from(tail), Uint8Array.of(10)]);
    assert.deepEqual(result.stdoutBytes, new Uint8Array(expected));
  } finally { await shell.dispose(); }
});

test("quoting refuses oversized output before reserving or materializing its buffer", async () => {
  const reservations: number[] = [];
  const allocation: ValueAllocation = { assertOpen() {}, reserve(bytes) { reservations.push(bytes); return { commit() {}, release() {} }; } };
  const reason = new Error("output byte limit");
  await assert.rejects(transformParameter("\n".repeat(16), "Q", {
    maximumBytes: 20, byteLocale: false, allocation,
    work: { remaining: 10_000, signal: new AbortController().signal, exhausted() { throw reason; } },
  }), error => error === reason);
  assert.deepEqual(reservations, [80], "only the admitted 16-byte input copy may exist");
});

for (const [input, expected] of [
  ["'", "\\'"],
  ["\u200b\u2060", "'\u200b\u2060'"],
  ["\u2028\u2029", "$'\\342\\200\\250\\342\\200\\251'"],
  ["\u{1faea}", "'\u{1faea}'"],
] as const) test(`parameter quoting shares Rust printf alternate rules for ${JSON.stringify(input)}`, async context => {
  const allocation: ValueAllocation = { assertOpen() {}, reserve() { return { commit() {}, release() {} }; } };
  const value = await transformParameter(input, "Q", {
    maximumBytes: 100, byteLocale: false, allocation,
    work: { remaining: 10_000, signal: new AbortController().signal, exhausted() { assert.fail("unexpected limit"); } },
  });
  assert.deepEqual(shellValueBytes(value), new TextEncoder().encode(expected));
  for (const maximumBytes of [1024, Infinity]) {
    const { shell } = setup({ env: { LC_ALL: "C.UTF-8", value: input }, limits: { maxExpansionBytes: maximumBytes } });
    context.after(() => shell.dispose());
    for (const source of ['say "${value@Q}"', 'for i in a b; do dump="${value@Q}"; done; say "$dump"']) {
      const result = await shell.exec(source);
      assert.deepEqual([result.exitCode, result.stderr, result.stdout], [0, "", expected + "\n"]);
    }
  }
});

for (const value of ["\u200b\u2060", "\u{1faea}"]) test(`declaration quoting shares Rust Unicode printability for ${JSON.stringify(value)}`, async context => {
  const { shell } = setup({ env: { LC_ALL: "C.UTF-8", value } });
  context.after(() => shell.dispose());
  const scalar = await shell.exec("declare -p value");
  assert.equal(scalar.stdout, `declare -x value="${value}"\n`);
  assert.equal(scalar.exitCode, 0, scalar.stderr);
  const array = await shell.exec('declare -A array; array[$value]="$value"; declare -p array');
  assert.equal(array.stdout, `declare -A array=([${value}]="${value}" )\n`);
  assert.equal(array.exitCode, 0, array.stderr);
});

for (const [key, expected] of [
  ["safe", "safe"], ["@", '"@"'], ["a@b", "a@b"], ["a:~", '"a:~"'],
  ["\u200b\ue0bf", "\u200b\ue0bf"], ["a b", '"a b"'],
] as const) test(`associative key quoting is shared by declarations, set and metadata: ${JSON.stringify(key)}`, async context => {
  const { shell } = setup({ env: { LC_ALL: "C.UTF-8", key } });
  context.after(() => shell.dispose());
  const declaration = `arr=([${expected}]="value" )`;
  for (const [source, output] of [
    ["declare -p arr", `declare -A ${declaration}\n`],
    ['dump="${arr[@]@A}"; say "$dump"', `declare -A ${declaration}\n`],
    ['dump="${arr[@]@K}"; say "$dump"', `${expected} "value" \n`],
  ] as const) {
    const result = await shell.exec(`declare -A arr; arr[$key]=value; ${source}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, output);
  }
  const result = await shell.exec("declare -A arr; arr[$key]=value; set");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.split("\n").find(line => line.startsWith("arr=")), declaration);
});

test("associative metadata quotes raw-byte keys without replacement decoding", async context => {
  const { shell } = setup({ env: { LC_ALL: "C.UTF-8" } });
  context.after(() => shell.dispose());
  for (const [source, output] of [
    ["declare -p arr", "declare -A arr=([$'\\377']=\"value\" )\n"],
    ['dump="${arr[@]@A}"; say "$dump"', "declare -A arr=([$'\\377']=\"value\" )\n"],
    ['dump="${arr[@]@K}"; say "$dump"', "$'\\377' \"value\" \n"],
  ] as const) {
    const result = await shell.exec(`declare -A arr; key=$'\\377'; arr[$key]=value; ${source}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, output);
  }
});

test("declaration quoting enforces output byte limits", async context => {
  const { shell } = setup({ env: { value: "\x01".repeat(40) } });
  context.after(() => shell.dispose());
  const result = await shell.exec("declare -p value", { limits: { maxOutputBytes: 256 } });
  assert.equal(result.stdout, "declare -x value=$'" + "\\001".repeat(40) + "'\n");
  assert.equal(result.exitCode, 0, result.stderr);
  await assert.rejects(shell.exec("declare -p value", { limits: { maxOutputBytes: 64 } }),
    error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
});

test("escape decoding allocates exactly its measured output before publishing owned bytes", async () => {
  const reservations: number[] = [];
  const allocation: ValueAllocation = { assertOpen() {}, reserve(bytes) { reservations.push(bytes); return { commit() {}, release() {} }; } };
  const value = await transformParameter("\\377z", "E", {
    maximumBytes: 20, byteLocale: false, allocation,
    work: { remaining: 10_000, signal: new AbortController().signal, exhausted() { assert.fail("unexpected limit"); } },
  });
  assert.deepEqual(reservations, [69, 66, 70]);
  assert.deepEqual(shellValueBytes(value), Uint8Array.of(255, 122));
});

for (const [input, expected] of [
  [String.raw`\c\\n`, [28, 10]],
  [String.raw`\c\\0tail`, [28]],
  [String.raw`\c\\x41`, [28, 65]],
] as const) test(`parameter control escape preserves the following escape: ${input}`, async () => {
  const allocation: ValueAllocation = { assertOpen() {}, reserve() { return { commit() {}, release() {} }; } };
  const value = await transformParameter(input, "E", {
    maximumBytes: 100, byteLocale: false, allocation,
    work: { remaining: 10_000, signal: new AbortController().signal, exhausted() { assert.fail("unexpected limit"); } },
  });
  assert.deepEqual(shellValueBytes(value), Uint8Array.from(expected));
});

for (const locale of ["C", "C.UTF-8"]) test(`escape transforms use ${locale} Unicode rules and skip oversized wide values`, async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()), commands: new CommandRegistry(basicCommands()), env: { LC_ALL: locale } });
  try {
    const result = await shell.exec('value=\'\\uE9|\\U200000|\\ud800|a\\U80000000tail\'; printf %s "${value@E}"');
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.stdoutBytes, new Uint8Array(Buffer.from(locale === "C"
      ? "5c75303045397c5c5530303230303030307c5c75443830307c617461696c"
      : "c3a97cf8888080807ceda0807c617461696c", "hex")));
  } finally { await shell.dispose(); }
});

for (const escape of ["\\0", "\\x00", "\\u0000", "\\c@"])
  for (const offset of [1023, 1024]) test(`escape transform truncates ${escape} at chunk offset ${offset}`, async () => {
    const allocation: ValueAllocation = { assertOpen() {}, reserve() { return { commit() {}, release() {} }; } };
    const value = await transformParameter("x".repeat(offset) + escape + "tail", "E", {
      maximumBytes: 2048, byteLocale: false, allocation,
      work: { remaining: 100_000, signal: new AbortController().signal, exhausted() { assert.fail("unexpected limit"); } },
    });
    assert.deepEqual(shellValueBytes(value), new TextEncoder().encode("x".repeat(offset)));
  });

test("escape transform admits normalized C locale output before allocating it", async () => {
  const reservations: number[] = [];
  const allocation: ValueAllocation = { assertOpen() {}, reserve(bytes) { reservations.push(bytes); return { commit() {}, release() {} }; } };
  const reason = new Error("output byte limit");
  await assert.rejects(transformParameter("\\uE9", "E", {
    maximumBytes: 4, byteLocale: true, allocation,
    work: { remaining: 10_000, signal: new AbortController().signal, exhausted() { throw reason; } },
  }), error => error === reason);
  assert.deepEqual(reservations, [68]);
});

test("case conversion admits UTF-8 growth before allocating its output", async () => {
  const reservations: number[] = [];
  const allocation: ValueAllocation = { assertOpen() {}, reserve(bytes) { reservations.push(bytes); return { commit() {}, release() {} }; } };
  const reason = new Error("output byte limit");
  await assert.rejects(transformParameter("ȿ", "U", {
    maximumBytes: 2, byteLocale: false, allocation,
    work: { remaining: 10_000, signal: new AbortController().signal, exhausted() { throw reason; } },
  }), error => error === reason);
  assert.deepEqual(reservations, [66], "only the admitted input copy may exist");
});

for (const operator of ["Q", "E", "U", "u", "L"] as const) for (const reason of [false, { cancelled: operator }]) test(`${operator} cooperates with live ${typeof reason} cancellation`, async () => {
  const allocation: ValueAllocation = { assertOpen() {}, reserve() { return { commit() {}, release() {} }; } };
  const controller = new AbortController();
  const pending = transformParameter("A".repeat(100_000), operator, {
    maximumBytes: 1_000_000, byteLocale: false, allocation,
    work: { remaining: 10_000_000, signal: controller.signal, exhausted() { assert.fail("unexpected limit"); } },
  });
  const timer = setTimeout(() => controller.abort(reason), 0);
  try { await assert.rejects(pending, error => error === reason); }
  finally { clearTimeout(timer); }
});

for (const operator of ["E", "u"] as const) test(`${operator} reuses unchanged scalars without full-value allocations`, async () => {
  const input = "Abc ".repeat(16_384);
  const allocation: ValueAllocation = {
    assertOpen() {},
    reserve() { assert.fail("unchanged scalar must not allocate a byte buffer"); },
  };
  const value = await transformParameter(input, operator, {
    maximumBytes: input.length, byteLocale: false, allocation,
    work: { remaining: input.length, signal: new AbortController().signal, exhausted() { assert.fail("unexpected limit"); } },
  });
  assert.equal(value, input);
});

for (const [operator, input, expected, byteLocale] of [
  ["E", "É😀", "É😀", false],
  ["E", "É😀", "É😀", true],
  ["u", "Éabc", "Éabc", false],
  ["u", "ßabc", "ßabc", false],
  ["u", "éabc", "éabc", true],
  ["E", "", "", false],
  ["u", "", "", false],
  ["E", "A\\n", "A\n", false],
  ["E", "A\0tail", "A", false],
  ["E", "A\ud800", "A�", false],
  ["u", "aBC", "ABC", false],
  ["u", "éabc", "Éabc", false],
  ["u", "ȿabc", "Ȿabc", false],
  ["u", "A\ud800", "A�", false],
] as const) test(`${operator} preserves scalar bytes for ${JSON.stringify(input)} in ${byteLocale ? "C" : "UTF-8"}`, async () => {
  const allocation: ValueAllocation = { assertOpen() {}, reserve() { return { commit() {}, release() {} }; } };
  const value = await transformParameter(input, operator, {
    maximumBytes: 100, byteLocale, allocation,
    work: { remaining: 10_000, signal: new AbortController().signal, exhausted() { assert.fail("unexpected limit"); } },
  });
  assert.deepEqual(shellValueBytes(value), new TextEncoder().encode(expected));
});

for (const operator of ["E", "u"] as const) for (const [input, maximumBytes, remaining] of [
  ["Abc", 2, 100], ["Éabc", 4, 100], ["Abc", 3, 0],
] as const) test(`${operator} checks unchanged scalar limits: ${JSON.stringify([input, maximumBytes, remaining])}`, async () => {
  const reason = new Error("transform limit");
  const allocation: ValueAllocation = { assertOpen() {}, reserve() { assert.fail("limit must precede allocation"); } };
  await assert.rejects(transformParameter(input, operator, {
    maximumBytes, byteLocale: false, allocation,
    work: { remaining, signal: new AbortController().signal, exhausted() { throw reason; } },
  }), error => error === reason);
});

for (const [operator, input, expected] of [
  ["E", "Abc ".repeat(1024), "Abc ".repeat(1024)],
  ["u", "Abc ".repeat(1024), "Abc ".repeat(1024)],
  ["E", "Abc ".repeat(1024) + "\\nend", "Abc ".repeat(1024) + "\nend"],
  ["u", "abc ".repeat(1024), "Abc " + "abc ".repeat(1023)],
] as const) test(`${operator} preserves complete repeated scalar assignments (${input.length} characters)`, async context => {
  const { shell } = setup({ env: { value: input } });
  context.after(() => shell.dispose());
  const result = await shell.exec('for i in {1..3}; do result="${value@' + operator + '}"; done; say "$result"');
  assert.deepEqual([result.exitCode, result.stderr, result.stdout], [0, "", expected + "\n"]);
});
