import assert from "node:assert/strict";
import test from "node:test";
import { chunks, run } from "./helpers.js";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createStandardCommands } from "../../src/commands/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { streamCommands } from "../../src/commands/streams.js";

for (const [args, stdin, expected] of [
  [["-d", "[a*65536]b-d[a*02]"], "aabccdd--zz", "--zz"],
  [["-s", "[a*65536]b-d[a*02]"], "aabccdd--zz", "abcd--zz"],
  [["-ds", "[x*65536]0-9", "[a*65536]b-d[a*02]"], "aaxx11bbccdd--zz", "abcd--zz"],
  [["-cs", "[a*65536]b-d[a*02]"], "aa11b--czz", "aa1b-cz"],
] as const) {
  test(`tr membership sets do not expand repeat counts: ${JSON.stringify(args)}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const commands = streamCommands();
    const push = Array.prototype.push;
    let largestNumericArray = 0;
    Array.prototype.push = function <Entry>(this: Entry[], ...items: Entry[]): number {
      if (typeof items[0] === "number") largestNumericArray = Math.max(largestNumericArray, this.length + items.length);
      return push.apply(this, items);
    };
    let result;
    try {
      result = await run("tr", args, { fs, commands, stdin: chunks(stdin) });
    } finally {
      Array.prototype.push = push;
      await fs.destroy();
    }
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
    assert.ok(largestNumericArray <= 1024, `short membership sets allocated ${largestNumericArray} numeric slots`);
  });
}

for (const [args, stdin, expected] of [
  [["-d", "[:]"], "[a:b]\n", "ab\n"],
  [["[:]", "   "], "[a:b]\n", " a b \n"],
  [["-d", "[:0-9]"], "[a:5]\n", "a\n"],
  [["a-z", "[x*]"], "hello\n", "xxxxx\n"],
  [["abc", "[=*]"], "abc\n", "===\n"],
  [["abcde", "[=*3]yz"], "abcde", "===yz"],
  [["abc", "[=*0]"], "abc", "==="],
  [["abc", "[\\075*]"], "abc", "==="],
  [["[===]", "x"], "a=b", "axb"],
  [["-s", "a", "[b*]"], "aaa", "b"],
  [["ab[:upper:]", "[:*2][:lower:]"], "abCD\n", "::cd\n"],
  [["abcd", "[:*2]:]"], "abcd", ":::]"],
  [["abcd", "[:*]:]"], "abcd", ":::]"],
  [["abcd", "[:*0]:]"], "abcd", ":::]"],
  [["a-e", "[x*3]yz"], "abcde\n", "xxxyz\n"],
  [["a-e", "[x*03]yz"], "abcde", "xxxyz"],
  [["a-e", "[x*0]"], "abcde", "xxxxx"],
  [["a-e", "[x*]yz"], "abcde", "xxxyz"],
  [["a-e", "[x*999999999999999999999]yz"], "abcde", "xxxxx"],
  [["a-j", "[x*010]yz"], "abcdefghij", "xxxxxxxxyz"],
  [["a-e", "[\\170*3]yz"], "abcde", "xxxyz"],
  [["[x*3]", "a"], "x[x*3]xyz\n", "a[a*3]ayz\n"],
  [["-d", "[x*3]"], "x[x*3]xyz\n", "[*3]yz\n"],
  [["-c", "x", "[y*]"], "abcx", "yyyx"],
  [["-ts", "a-e", "[x*3]"], "abcde", "xde"],
  [["-ds", "a", "[x*3]"], "axxxb", "xb"],
  [["-d", "[=a=]"], "a=b[c]\n", "=b[c]\n"],
  [["[=a=]", "x"], "a=b[c]", "x=b[c]"],
  [["-d", "[=\\141=]"], "a=b[c]", "=b[c]"],
  [["-d", "[:digit:]"], "a1b2", "ab"],
  [["-s", "[a*2]b", "xyzq"], "aabbqqq", "yzq"],
  [["-ts", "[a*2]b", "xy"], "aabbqqq", "ybbqqq"],
  [["[a*2][:lower:]", "01[:upper:]"], "abc", "ABC"],
  [["-d", "[a*3]-z"], "a-zb", "b"],
  [["-d", "z-[a*3]"], "a-zb", "b"],
  [["-ds", "[x*3][:digit:][:digit:]", "[a*3]b-d[:space:]b-d"], "xx1aabb \t\tcdd", "ab \tcd"],
  [["-ts", "", "[x*]"], "xxab", "xxab"],
  [["-ts", "", "[x*0]"], "xxab", "xxab"],
  [["-s", "", "[x*2]"], "xxab", "xab"],
  [["-ts", "", ""], "xxab", "xxab"],
  [["-ts", "a", "[x*]b"], "aabbb", "b"],
  [["-s", "", "[x*]y"], "xxyy", "xxy"],
] as const) {
  test(`tr set expressions: ${JSON.stringify(args)}`, async () => {
    const result = await run("tr", [...args], { stdin: chunks(stdin) });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
  });
}

for (const [args, message] of [
  [["-d", "[a*65536]z-a[:unknown:]"], "unknown character class 'unknown'"],
  [["-d", "\\000-\\377[a*65536]z-a"], "range endpoints are in reverse order"],
  [["-s", "[a*65536][b*08]"], "invalid repeat expression"],
  [["-ds", "[a*65536]", "[b*0]"], "the [c*] construct may appear in string2 only when translating"],
  [["-s", "", "[x*]"], "second character set must not be empty"],
  [["", "[x*0]"], "second character set must not be empty"],
] as const) {
  test(`tr membership sets validate every expression: ${JSON.stringify(args)}`, async () => {
    const result = await run("tr", args);
    assert.equal(result.exitCode, 2);
    assert.equal(result.stderr, `tr: ${message}\n`);
    assert.equal(result.stdout, "");
  });
}

for (const args of [["[x*]", "a"], ["[x*0]", "a"], ["abc", "[x*08]"], ["abc", "[x*]yz[z*]"], ["-d", "[:unknown:]"], ["-ds", "a", "[b*]"], ["-ds", "a", "[b*0]"]]) {
  test(`tr rejects invalid set expression: ${JSON.stringify(args)}`, async () => {
    const result = await run("tr", args);
    assert.equal(result.exitCode, 2);
    assert.ok(result.stderr.startsWith("tr: "));
  });
}

for (const [args, input, expected, status] of [
  ["'é' 'x'", "é", "xx", 0],
  ["-d 'é'", "aé", "a", 0],
  ["-s 'é'", "éé", "éé", 0],
  ["'a' 'é'", "a", "�", 0],
  ["'0-9a-z' '[:digit:]'", "abc", "", 1],
  ["-s '0-9a-z' '[:digit:]'", "abc", "", 1],
  ["'0-9' '[:upper:]'", "123", "", 1],
  ["'a[:lower:]' '[:upper:]'", "abc", "", 1],
  ["'a-z' '[:upper:]'", "abc", "", 1],
  ["'A-Z' '[:lower:]'", "ABC", "", 1],
  ["'[:lower:]' '[:upper:]'", "abc", "ABC", 0],
  ["'[:upper:]' '[:lower:]'", "ABC", "abc", 0],
  ["'a[:lower:]' 'b[:upper:]'", "abc", "ABC", 0],
  ["'a-z' 'A-Z'", "abc", "ABC", 0],
  ["-t '' '[:digit:]'", "", "", 1],
  ["-t '' '[:upper:]'", "", "", 1],
] as const) {
  for (const mode of ["substitution", "loop", "arithmetic-loop"] as const) {
    test(`tr optimized ${mode}: ${args}`, async () => {
      const shell = new Shell({ fs: (createMemoryFuseFileSystem()), commands: new CommandRegistry(createStandardCommands()) });
      try {
        const pipeline = `printf '%s' '${input}' | tr ${args}`;
        const direct = await shell.exec(pipeline);
        assert.equal(direct.exitCode, status, direct.stderr);
        assert.equal(direct.stdout, expected);
        const assignment = `out=$(${pipeline}); status=$?`;
        const body = mode === "substitution" ? assignment : `${mode === "loop" ? "for i in 1 2" : "for ((i=0;i<2;i++))"}; do ${assignment}; done`;
        const result = await shell.exec(`${body}; printf '%s' "$out"; exit "$status"`);
        assert.equal(result.exitCode, direct.exitCode, result.stderr);
        assert.equal(result.stdout, direct.stdout);
        assert.equal(result.stderr, direct.stderr.repeat(mode === "substitution" ? 1 : 2));
      } finally {
        await shell.dispose();
      }
    });
  }
}
