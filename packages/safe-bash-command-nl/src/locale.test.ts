import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createNlCommand, type NlCommandsOptions } from "./index.js";

async function run(args: string[], input: string, env: Record<string, string>, options: NlCommandsOptions = {}) {
  const values = createCommandArguments(["-w1", "-s|", ...args]);
  const stdout: Buffer[] = [];
  let stderr = "";
  const result = await createNlCommand(options).execute({
    command: "nl", args: values.args, argumentValues: values, cwd: "/", env,
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout.push(Buffer.from(bytes)); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  return { exitCode: result.exitCode, stdout: Buffer.concat(stdout).toString(), stderr };
}

// Recorded GNU nl 9.4/9.12 output; no native executable is needed by these tests.
for (const locale of ["C", "C.UTF-8"]) {
  for (const pattern of ["a**", "a***", "\\(a\\)**", "a*", "\\(a\\)*"]) {
    test(`nl accepts repeated BRE stars ${pattern} in ${locale}`, async () => {
      assert.deepEqual(await run(["-b", `p${pattern}`], "a\naa\nb\n*\na*\n\n", { LC_ALL: locale }), {
        exitCode: 0, stdout: "1|a\n2|aa\n3|b\n4|*\n5|a*\n6|\n", stderr: "",
      });
    });
  }
  for (const pattern of ["\\*", "[*]", "*"]) {
    test(`nl retains literal BRE stars ${pattern} in ${locale}`, async () => {
      assert.deepEqual(await run(["-b", `p${pattern}`], "a\n*\na*\n", { LC_ALL: locale }), {
        exitCode: 0, stdout: "  a\n1|*\n2|a*\n", stderr: "",
      });
    });
  }
}

// GNU nl's locale-aware BRE contract: dot selects one character and alpha
// includes letters outside ASCII in UTF-8 locales. Output retains input bytes.
for (const [section, delimiter] of [["b", ""], ["h", "\\:\\:\\:\n"], ["f", "\\:\n"]] as const) {
  for (const [pattern, input, expected] of [
    ["^.$", "é\n𐐀\nA\nab\n", "1|é\n2|𐐀\n3|A\n  ab\n"],
    ["[[:alpha:]]", "é\n𐐀\nA\n1\n", "1|é\n2|𐐀\n3|A\n  1\n"],
    ["^[é𐐀]$", "é\n𐐀\nA\n", "1|é\n2|𐐀\n  A\n"],
  ]) test(`nl ${section} selects UTF-8 records with ${pattern}`, async () => {
    assert.deepEqual(await run([`-${section}p${pattern}`], delimiter + input, { LC_ALL: "C.UTF-8" }), {
      exitCode: 0, stdout: (delimiter ? "\n" : "") + expected, stderr: "",
    });
  });
}

for (const [env, unicode] of [
  [{}, true],
  [{ LANG: "C.UTF-8" }, true],
  [{ LC_CTYPE: "C.UTF-8", LANG: "C" }, true],
  [{ LC_ALL: "C.UTF-8", LC_CTYPE: "C" }, true],
  [{ LC_ALL: "", LC_CTYPE: "C.UTF-8", LANG: "C" }, true],
  [{ LC_ALL: "C", LC_CTYPE: "C.UTF-8", LANG: "C.UTF-8" }, false],
  [{ LC_CTYPE: "POSIX", LANG: "C.UTF-8" }, false],
] as const) test(`nl honors locale precedence ${JSON.stringify(env)}`, async () => {
  assert.deepEqual(await run(["-bp^.$"], "é\nA\n", env), {
    exitCode: 0, stdout: unicode ? "1|é\n2|A\n" : "  é\n1|A\n", stderr: "",
  });
});

test("nl bounds UTF-8 pattern matching before emitting a record", async () => {
  const result = await run(["-bp^.$"], "é\n", { LC_ALL: "C.UTF-8" }, { limits: { maxSteps: 1 } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.notEqual(result.stderr, "");
});
