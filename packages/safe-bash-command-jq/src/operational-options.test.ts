import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { run } from "./test-helpers.js";

const suite = '# recorded jq 1.7.1 test-file format\n.[]\n[1,2]\n1\n2\n\nempty\nnull\n\n';
const passing = "Test #1: '.[]' at line number 2\nTest #2: 'empty' at line number 7\n2 of 2 tests passed (0 malformed, 0 skipped)\n";

for (const prefix of [[], ["--rawfile", "unused", "/value"]]) {
  test(`metadata flags terminate argument parsing (${prefix.length ? "async" : "sync"})`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/value", new TextEncoder().encode("value"));
    try {
      for (const [flag, output] of [["--version", "jq-1.7.1\n"], ["--build-configuration", "safe-bash-command-jq (TypeScript)\n"]]) {
        const result = await run([...prefix, flag!, "--rawfile", "ignored", "/missing"], "invalid JSON", {}, { fs });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, output);
        assert.equal(result.stderr, "");
      }
      const help = await run([...prefix, "--help"], "", {}, { fs });
      assert.equal(help.exitCode, 0);
      assert.equal(help.stderr, "");
      for (const flag of ["--raw-output", "--null-input", "--slurp", "--argjson", "--from-file", "--exit-status", "--build-configuration", "--run-tests", "--stream", "--seq", "--unbuffered", "--raw-output0", "-L"]) {
        assert.ok(help.stdout.includes(flag), flag);
      }
    } finally { fs.destroy(); }
  });
}

test("run-tests accepts stdin and virtual files, ignoring preceding output/input flags", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/suite", new TextEncoder().encode(suite));
  for (const args of [["--run-tests"], ["-nRrse", "--run-tests", "/suite"]]) {
    const result = await run(args, suite, {}, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, passing);
  }
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/suite")), suite);
});

for (const [input, message, malformed] of [
  ['.\n1\n2\n\n', "*** Expected 2, but got 1", 0],
  ['empty\nnull\n1\n\n', "*** Insufficient results", 0],
  ['1,2\nnull\n1\n\n', "*** Superfluous result: 2", 0],
  ['.\nnot-json\n\n', "*** Input is invalid", 1],
  ['.\nnull\nnot-json\n\n', "*** Expected result is invalid", 1],
  ['.\n', "*** Missing input", 1],
  ['%%FAIL\n.\nexpected diagnostic\n\n', "*** Test program compiled that should not have", 1],
] as const) {
  test(`run-tests reports ${message}`, async () => {
    const result = await run(["--run-tests"], input);
    assert.equal(result.exitCode, 1, result.stderr);
    assert.equal(result.stderr, "");
    assert.ok(result.stdout.includes(message), result.stdout);
    assert.ok(result.stdout.endsWith(`0 of 1 tests passed (${malformed} malformed, 0 skipped)\n`), result.stdout);
  });
}

test("run-tests supports compile failures, skips and take", async () => {
  const compile = await run(["--run-tests"], "%%FAIL IGNORE MSG\n(\nignored diagnostic\n\n");
  assert.equal(compile.exitCode, 0, compile.stderr);
  assert.ok(compile.stdout.endsWith("1 of 1 tests passed (0 malformed, 0 skipped)\n"));
  const selected = await run(["--run-tests", "--skip", "1", "--take", "1"], suite);
  assert.equal(selected.exitCode, 0, selected.stderr);
  assert.equal(selected.stdout, "Skipped 1 tests\nTest #2: 'empty' at line number 7\n1 of 1 tests passed (0 malformed, 1 skipped)\n");
});

for (const [limits, input] of [
  [{ maxInputBytes: 20 }, suite],
  [{ maxSourceBytes: 2 }, "empty\nnull\n\n"],
  [{ maxOutputBytes: 10 }, suite],
  [{ maxResults: 1 }, suite],
  [{ maxSteps: 100 }, "repeat(.)\nnull\n" + "null\n".repeat(100) + "\n"],
] as const) {
  test(`run-tests retains ${Object.keys(limits)[0]}`, async () => {
    const result = await run(["--run-tests"], input, { limits });
    assert.equal(result.exitCode, 5, result.stderr);
    assert.ok(result.stderr.includes(`${Object.keys(limits)[0]} limit exceeded`), result.stderr);
  });
}

test("build configuration observes output limits and -- ends flag parsing", async () => {
  const limited = await run(["--build-configuration"], "", { limits: { maxOutputBytes: 1 } });
  assert.equal(limited.exitCode, 5);
  assert.equal(limited.stdout, "");
  assert.ok(limited.stderr.includes("maxOutputBytes"));
  const literal = await run(["-nr", "--", '"--build-configuration"']);
  assert.equal(literal.exitCode, 0, literal.stderr);
  assert.equal(literal.stdout, "--build-configuration\n");
});

test("test cases use structural JSON equality and virtual modules", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/modules");
  await writeFuseFile(fs, "/modules/increment.jq", new TextEncoder().encode("def increment: . + 1;"));
  const result = await run(["--arg", "unused", "value", "-L", "/modules", "--run-tests"],
    'import "increment" as i; {b: i::increment, a: 1}\n2\n{"a":1,"b":3}\n\n', {}, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.ok(result.stdout.endsWith("1 of 1 tests passed (0 malformed, 0 skipped)\n"));
});

test("compile failure messages are checked and malformed cases do not hide the next case", async () => {
  const invalid = await run(["--run-tests"], "%%FAIL\n(\nwrong message\n\n.\n1\n1\n\n");
  assert.equal(invalid.exitCode, 1, invalid.stderr);
  assert.ok(invalid.stdout.includes("failed with wrong message"));
  assert.ok(invalid.stdout.endsWith("1 of 2 tests passed (1 malformed, 0 skipped)\n"));
  const mismatch = await run(["--run-tests"], '.\n1\n2\n\n.\n3\n3\n\n');
  assert.equal(mismatch.exitCode, 1, mismatch.stderr);
  assert.ok(mismatch.stdout.endsWith("1 of 2 tests passed (0 malformed, 0 skipped)\n"));
});

test("test mode preserves cancellation and stops before pulling more input after a failed write", async () => {
  const controller = new AbortController();
  const reason = new Error("cancelled test run");
  let closed = false;
  async function* input() {
    try {
      yield new TextEncoder().encode(".\n");
      assert.fail("input advanced after the report sink failed");
    } finally { closed = true; }
  }
  const sinkError = new Error("report sink failed");
  await assert.rejects(run(["--run-tests"], input(), {}, { stdout: { async write() { throw sinkError; } } }), error => error === sinkError);
  assert.equal(closed, true);
  await assert.rejects(run(["--run-tests"], suite, {}, {
    signal: controller.signal,
    stdout: { async write() { controller.abort(reason); } },
  }), error => error === reason);
});

// jq 1.7.1 exits 1 when its test file cannot be opened.
test("run-tests reports missing virtual test files", async () => {
  const result = await run(["--run-tests", "/missing"]);
  assert.equal(result.exitCode, 1, result.stderr);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("ENOENT"), result.stderr);
});
