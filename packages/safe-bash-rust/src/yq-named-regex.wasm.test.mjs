import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {readFile} from "node:fs/promises";
import {RustWasmBash} from "./index.js";
const namedCases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/named-regex-cases.json", import.meta.url), "utf8"));

const {cases: argumentCases} = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/regex-argument-cases.json", import.meta.url), "utf8"));
const {cases: classCases} = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/character-class-cases.json", import.meta.url), "utf8"));
const {cases: syntaxCases} = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/regex-syntax-cases.json", import.meta.url), "utf8"));
const {cases: testCases} = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/test-regex-cases.json", import.meta.url), "utf8"));
const cases = [...testCases, ...namedCases, ...argumentCases, ...classCases, ...syntaxCases];

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq matches native named regex groups`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const item of cases) {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`yq ${args}`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout], [item.exitCode, item.stdout], item.name);
      if ("stderr" in item) assert.equal(result.stderr, item.stderr, item.name);
      else if (item.exitCode) assert.match(result.stderr, /^Error: /u, item.name);
      else assert.equal(result.stderr, "", item.name);
    }
    const controller = new AbortController();
    const reason = new Error("cancel character class match");
    controller.abort(reason);
    const args = classCases[0].args.map(arg => `'${arg}'`).join(" ");
    await assert.rejects(shell.exec(`yq ${args}`, {stdin: classCases[0].input, signal: controller.signal}), error => error === reason);
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});

test("Rust yq named regex budgets and jq compatibility", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const [expression, input, limits, diagnostic] of [
      ['test("(?P<x>a+)+b")', "a".repeat(20), {maxLoopIterations: 1000}, /maxSteps/u],
      ['test("a")', "a".repeat(1000), {maxMemoryBytes: 4096}, /maxMemoryBytes/u],
      ['match("(?P<x>a)"; "g")', "a".repeat(100), {maxLoopIterations: 100}, /maxSteps/u],
      ['[match("(?P<x>a)"; "g")]', "a".repeat(20), {maxMemoryBytes: 4096}, /maxMemoryBytes/u],
      ['match("(?P<x>a+)+b")', "a".repeat(20), {maxLoopIterations: 10000}, /maxSteps/u],
      ['match("[\\\\pL]"; "g")', "é".repeat(100), {maxLoopIterations: 100}, /maxSteps/u],
      ['[match("\\\\pL"; "g")]', "é".repeat(20), {maxMemoryBytes: 4096}, /maxMemoryBytes/u],
    ]) {
      const result = await shell.exec(`yq '${expression}'`, {stdin: input, limits});
      assert.notEqual(result.exitCode, 0);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, diagnostic);
    }
    for (const functionName of ["match", "capture", "test"]) for (const argument of ["{}", "12", "null"]) {
      const result = await shell.exec(`jq -nc '"abc{}12null" | ${functionName}(${argument})'`);
      assert.equal(result.exitCode, 5, result.stderr);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /string/u);
    }
    for (const [pattern, expected] of [["a(?=a)", "a"], ["(?<=a)a", "a"], [String.raw`(a)\1`, "aa"]]) {
      const result = await shell.exec(`jq -nc '"aa" | match(${JSON.stringify(pattern)}) | .string'`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, JSON.stringify(expected) + "\n", ""]);
    }
    const jq = await shell.exec(`jq -nc '"é😀" | match("(?<x>😀)")'`);
    assert.equal(jq.exitCode, 0, jq.stderr);
    assert.deepEqual(JSON.parse(jq.stdout), {offset: 1, length: 1, string: "😀", captures: [{offset: 1, length: 1, string: "😀", name: "x"}]});
    const invalid = await shell.exec(`jq -nc '"a" | capture("(?P<x>a)")'`);
    assert.equal(invalid.exitCode, 5);
    assert.match(invalid.stderr, /Regex failure: unsupported jq regular expression group/u);
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});
