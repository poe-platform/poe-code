import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { shellValueFromBytes, type ShellValue } from "safe-bash-contracts/value";
import { createNumfmtCommand, type NumfmtLimits } from "./index.js";

async function run(args: ShellValue[], stdin = "", env: Record<string, string> = { LC_ALL: "C.UTF-8" }, limits: Partial<NumfmtLimits> = {}) {
  const argumentValues = createCommandArguments(args);
  const output: Uint8Array[] = [], errors: Uint8Array[] = [];
  const result = await createNumfmtCommand({ limits }).execute({
    command: "numfmt", args: argumentValues.args, argumentValues, env, cwd: "/", fs: createMemoryFuseFileSystem(),
    stdin: toByteSource(stdin), signal: new AbortController().signal,
    stdout: { async write(bytes) { output.push(bytes.slice()); } },
    stderr: { async write(bytes) { errors.push(bytes.slice()); } },
  });
  return { ...result, stdout: Buffer.concat(output), stderr: Buffer.concat(errors).toString() };
}

// Recorded GNU coreutils 9.7, 9.10 and 9.12 UTF-8 references.
// GNU 9.4 counted bytes and is not the package's compatibility target.
for (const [suffix, spaces] of [["B", 6], ["é", 6], ["字", 5], ["😀", 5], ["e\u0301", 6]] as const) {
  for (const left of [false, true]) for (const format of [false, true]) for (const stdin of [false, true]) {
    test(`display padding: ${suffix}, left=${left}, format=${format}, stdin=${stdin}`, async () => {
      const option = format ? `--format=%${left ? "-" : ""}8f` : `--padding=${left ? "-" : ""}8`;
      const rendered = `1${suffix}`;
      const expected = (left ? rendered + " ".repeat(spaces) : " ".repeat(spaces) + rendered) + "\n";
      assert.deepEqual(await run([option, `--suffix=${suffix}`, ...(stdin ? [] : ["1"])], stdin ? "1\n" : ""),
        { exitCode: 0, stdout: Buffer.from(expected), stderr: "" });
    });
  }
}

for (const [locale, separator] of [["fr_FR.UTF-8", "\u202f"], ["de_DE.UTF-8", "."], ["en_US.UTF-8", ","]]) {
  for (const left of [false, true]) for (const format of [false, true]) test(`grouped display padding: ${locale}, left=${left}, format=${format}`, async () => {
    const args = format ? [`--format=%'${left ? "-" : ""}12f`] : ["--grouping", `--padding=${left ? "-" : ""}12`];
    const rendered = `1${separator}234`;
    const expected = (left ? rendered + "       " : "       " + rendered) + "\n";
    for (const stdin of [false, true]) assert.deepEqual(await run([...args, ...(stdin ? [] : ["1234"])], stdin ? "1234\n" : "",
      { LC_ALL: "", LC_NUMERIC: locale!, LC_CTYPE: "C.UTF-8", LC_MESSAGES: "C" }),
    { exitCode: 0, stdout: Buffer.from(expected), stderr: "" });
  });
}

test("format affixes surround the padded value and preserve precision", async () => {
  assert.deepEqual(await run(["--format=字%8.2fé", "--suffix=😀", "1.25"]),
    { exitCode: 0, stdout: Buffer.from("字  1.25😀é\n"), stderr: "" });
  assert.deepEqual(await run(["--format=字%-8.2fé", "--suffix=e\u0301", "1.25"]),
    { exitCode: 0, stdout: Buffer.from("字1.25e\u0301   é\n"), stderr: "" });
});

test("the simple-line path measures UTF-8 unit separators in columns", async () => {
  for (const left of [false, true]) {
    const args = ["--to=si", "--unit-separator=字", `--padding=${left ? "-" : ""}8`, "1000"];
    const expected = left ? "1.0字k  \n" : "  1.0字k\n";
    for (const developer of [false, true]) {
      const result = await run([...(developer ? ["---debug"] : []), ...args]);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout.toString(), expected);
    }
  }
});

test("character locale controls display width independently of diagnostic quoting", async () => {
  for (const env of [{ LC_CTYPE: "C.UTF-8", LC_MESSAGES: "C" }, { LANG: "C.UTF-8", LC_MESSAGES: "C" }]) {
    assert.equal((await run(["--padding=8", "--suffix=é", "1"], "", env)).stdout.toString(), "      1é\n");
  }
  for (const env of [{ LC_ALL: "C", LC_CTYPE: "C.UTF-8" }, { LC_CTYPE: "C", LC_MESSAGES: "C.UTF-8" }]) {
    assert.equal((await run(["--padding=8", "--suffix=é", "1"], "", env)).stdout.toString(), "     1é\n");
  }
});

test("padding preserves invalid UTF-8 bytes", async () => {
  const suffix = Buffer.from([0xc3, 0xa9, 0xff, 0xe5, 0xad]);
  const result = await run(["--padding=8", shellValueFromBytes(Buffer.concat([Buffer.from("--suffix="), suffix])), "1"]);
  assert.deepEqual(result, { exitCode: 0, stdout: Buffer.concat([Buffer.from("   1"), suffix, Buffer.from("\n")]), stderr: "" });
});

test("display padding charges output bytes, including affixes and the newline", async () => {
  for (const left of [false, true]) {
    const args = [`--format=字%${left ? "-" : ""}8fé`, "--suffix=😀", "1"];
    const expected = Buffer.from(left ? "字1😀     é\n" : "字     1😀é\n");
    assert.deepEqual(await run(args, "", undefined, { maxOutputBytes: expected.length }),
      { exitCode: 0, stdout: expected, stderr: "" });
    for (const maxOutputBytes of [expected.length - 1, expected.length - 2]) {
      const result = await run(args, "", undefined, { maxOutputBytes });
      assert.equal(result.exitCode, 1);
      assert.ok(result.stdout.length <= maxOutputBytes);
    }
  }
});
