import assert from "node:assert/strict";
import test from "node:test";
import { runtimeSetup } from "./getopts/runtime/helpers.js";

// Recorded GNU Bash 5.2/5.3 operands, error tokens, statuses and output agree
// in both locales. Arithmetic wording differs, so only that wording is normalized.
for (const locale of ["C", "C.UTF-8"]) {
  for (const [option, byte] of [["é", 0xc3], ["中", 0xe4], ["🙂", 0xf0], ["", 0xff]] as const) {
    for (const destination of ["OPTIND", "integer", "plain", "direct"]) {
      if (byte === 0xff && destination !== "direct") continue;
      test(`${locale} preserves ${byte.toString(16)} in ${destination} assignment`, async t => {
        const { shell } = runtimeSetup({ env: { LC_ALL: locale } });
        t.after(() => shell.dispose());
        const target = destination === "OPTIND" ? "OPTIND" : "n";
        const declaration = destination === "integer" || destination === "direct" ? "declare -i n; " : "";
        const assignment = destination === "direct" ? `n=$'\\x${byte.toString(16)}'` : `getopts ':${option}' ${target} '-${option}'`;
        const result = await shell.exec(`${declaration}${assignment}; printf '<%s>\\n' "$${target}"`);
        assert.equal(result.exitCode, destination === "plain" ? 0 : 1);
        assert.deepEqual(Buffer.from(result.stdoutBytes), destination === "plain" ? Buffer.from([60, byte, 62, 10]) : Buffer.alloc(0));
        // Latin-1 gives each output byte one code unit; UTF-8 decoding would hide the bug.
        const stderr = Buffer.from(result.stderrBytes).toString("latin1")
          .replace(/: (?:arithmetic )?syntax error[^\n]*? \(error token is /, ': <arithmetic error> (error token is ');
        const prefix = destination === "direct" ? "" : "getopts: ";
        const raw = String.fromCharCode(byte);
        assert.equal(stderr, destination === "plain" ? "" : `shell: line 1: ${prefix}${raw}: <arithmetic error> (error token is "${raw}")\n`);
      });
    }
  }

  for (const script of [
    "getopts ':7' OPTIND '-7'; printf '<%s>\\n' \"$OPTIND\"",
    "declare -i n; getopts ':7' n '-7'; printf '<%s>\\n' \"$n\"",
    "declare -i n; n=$'7'; printf '<%s>\\n' \"$n\"",
  ]) {
    test(`${locale} retains numeric assignment: ${script}`, async t => {
      const { shell } = runtimeSetup({ env: { LC_ALL: locale } });
      t.after(() => shell.dispose());
      const result = await shell.exec(script);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, "<7>\n");
      assert.equal(result.stderr, "");
    });
  }
}

// Recorded Bash 5.2.21 diagnostics: byte offsets also survive valid Unicode,
// truncated UTF-8 sequences, invalid continuation bytes and numeric-token errors.
for (const [expression, operandHex, tokenHex] of [
  ["  1+\\xff", "312bff", "ff"],
  ["a[é\\xff🙂]+)", "615bc3a9fff09f99825d2b29", "29"],
  ["a[\\xe4\\xb8]+)", "615be4b85d2b29", "29"],
  ["a[\\xf0\\x90\\x80]+)", "615bf090805d2b29", "29"],
  ["a[\\xe0\\x80\\xff]+)", "615be080ff5d2b29", "29"],
  ["a[\\xff]+09", "615bff5d2b3039", "3039"],
] as const) {
  test(`integer diagnostic slices preserve bytes: ${expression}`, async t => {
    const { shell } = runtimeSetup({ env: { LC_ALL: "C.UTF-8" } });
    t.after(() => shell.dispose());
    const result = await shell.exec(`declare -A a; declare -i n; n=$'${expression}'; printf unreachable`);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    const stderr = Buffer.from(result.stderrBytes).toString("latin1");
    assert.ok(stderr.startsWith(`shell: line 1: ${Buffer.from(operandHex, "hex").toString("latin1")}: `), stderr);
    assert.ok(stderr.endsWith(`(error token is "${Buffer.from(tokenHex, "hex").toString("latin1")}")\n`), stderr);
  });
}

test("byte-backed integer expressions still evaluate Unicode associative keys", async t => {
  const { shell } = runtimeSetup({ env: { LC_ALL: "C.UTF-8" } });
  t.after(() => shell.dispose());
  const result = await shell.exec("declare -A a=([é]=2 [🙂]=3); declare -i n; n=$'a[é]+a[🙂]'; printf '<%s>\\n' \"$n\"");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "<5>\n");
  assert.equal(result.stderr, "");
});
