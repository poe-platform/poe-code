import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createStatCommand } from "./command.js";

async function fixture(t: test.TestContext, maxOutputBytes = Infinity) {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/file", new TextEncoder().encode("hello"));
  const command = createStatCommand({ limits: { maxOutputBytes } });
  return async (args: string[], overrides: Partial<CommandContext> = {}) => {
    const values = createCommandArguments(args);
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = await command.execute({
      command: "stat", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      ...overrides,
    });
    return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) };
  };
}

test("long literal formats use bounded encoding allocations", async t => {
  const run = await fixture(t);
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  const literal = "a".repeat(32768);
  const result = await run(["--printf", literal, "/file"]);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout.toString(), literal);
  assert.ok(encode.mock.callCount() < 100, `encoding calls: ${encode.mock.callCount()}`);
});

test("batched literals preserve surrogate pairs, lone surrogates and format boundaries", async t => {
  const run = await fixture(t);
  for (const length of [4094, 4095, 4096]) {
    const literal = "a".repeat(length) + "😀é\ud800X\udc00";
    for (const option of ["--printf", "-c", "-f"]) {
      const result = await run([option, literal + "%%\\n", "/file"]);
      const suffix = option === "--printf" ? "%\n" : "%\\n\n";
      assert.deepEqual(result, { exitCode: 0, stdout: Buffer.from(literal + suffix), stderr: Buffer.alloc(0) });
    }
  }
});

test("small batches, large fields and raw escape bytes keep their order across rows and invocations", async t => {
  const run = await fixture(t);
  const prefix = "x%s\\377".repeat(300);
  const expected = Buffer.concat([
    Buffer.from(Array.from({ length: 300 }, () => [120, 53, 255]).flat()),
    Buffer.from(" ".repeat(4999) + "5"),
    Buffer.from("é".repeat(5000)),
    Buffer.from([0, 65, 10]),
  ]);
  const result = await run(["--printf", prefix + "%5000s" + "é".repeat(5000) + "\\0\\x41\\n", "/file", "/file"]);
  assert.deepEqual(result, { exitCode: 0, stdout: Buffer.concat([expected, expected]), stderr: Buffer.alloc(0) });
  assert.deepEqual(await run(["--printf", "%s", "/file"]), {
    exitCode: 0, stdout: Buffer.from("5"), stderr: Buffer.alloc(0),
  });
});

test("batched output preserves escape warnings and discards rows with invalid directives", async t => {
  const run = await fixture(t);
  const prefix = "a".repeat(8192);
  assert.deepEqual(await run(["--printf", prefix + "\\q\\", "/file"]), {
    exitCode: 0, stdout: Buffer.from(prefix + "q\\"),
    stderr: Buffer.from("stat: warning: unrecognized escape '\\q'\nstat: warning: backslash at end of format\n"),
  });
  const invalid = await run(["--printf", prefix + "\\q%2", "/file"]);
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout.length, 0);
  assert.ok(invalid.stderr.toString().startsWith("stat: warning: unrecognized escape '\\q'\n"));
  assert.ok(invalid.stderr.toString().includes("invalid stat format directive"));
});

test("GNU stat preserves a final literal percent and rejects incomplete width directives", async t => {
  const run = await fixture(t);
  // Recorded GNU stat output and status; no reference command runs in tests.
  for (const [format, expected] of [["%", "%"], ["prefix%", "prefix%"], ["%%", "%"], ["%%%", "%%"]] as const) {
    for (const option of ["--printf", "--format"]) {
      for (const mode of [[], ["--file-system"]]) {
        assert.deepEqual(await run([...mode, option, format, "/file"]), {
          exitCode: 0, stdout: Buffer.from(expected + (option === "--format" ? "\n" : "")), stderr: Buffer.alloc(0),
        });
      }
    }
  }
  for (const format of ["%2", "%2%", "%-", "%.", "%.2", "%0"]) {
    const result = await run(["--printf", format, "/file"]);
    assert.equal(result.exitCode, 1, format);
    assert.equal(result.stdout.length, 0);
    assert.ok(result.stderr.toString().includes("invalid stat format directive"));
  }
  assert.equal((await run(["-f", "%", "/file"])).exitCode, 1);
});

test("a final percent counts toward byte and aggregate output limits", async t => {
  const run = await fixture(t, 3);
  assert.deepEqual(await run(["--printf", "é%", "/file"]), {
    exitCode: 0, stdout: Buffer.from("é%"), stderr: Buffer.alloc(0),
  });
  for (const format of ["éx%", "é%", "é%%"]) {
    const result = await run(["--printf", format, "/file", "/file"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout.toString(), format === "éx%" ? "" : "é%");
    assert.ok(result.stderr.toString().includes("EFBIG"));
  }
});

test("batched output retains exact byte limits and aggregate row accounting", async t => {
  const run = await fixture(t, 8192);
  for (const format of ["é".repeat(4096), "%s".repeat(8192), "%8192s"]) {
    const exact = await run(["--printf", format, "/file"]);
    assert.equal(exact.exitCode, 0);
    assert.equal(exact.stdout.length, 8192);
    const over = await run(["--printf", format + "x", "/file"]);
    assert.equal(over.exitCode, 1);
    assert.equal(over.stdout.length, 0);
    assert.ok(over.stderr.toString().includes("EFBIG"));
  }
  const rows = await run(["--printf", "a".repeat(4097), "/file", "/file"]);
  assert.equal(rows.exitCode, 1);
  assert.equal(rows.stdout.length, 4097);
  assert.ok(rows.stderr.toString().includes("EFBIG"));
});

test("cancellation during formatting publishes no buffered row", async t => {
  const run = await fixture(t);
  const controller = new AbortController();
  const reason = new Error("cancel stat formatting");
  let writes = 0;
  await assert.rejects(run(["--printf", "x%s".repeat(300) + "\\q" + "a".repeat(8192), "/file"], {
    signal: controller.signal,
    stdout: { async write() { writes++; } },
    stderr: { async write() { controller.abort(reason); } },
  }), reason);
  assert.equal(writes, 0);
  assert.equal((await run(["--printf", "%s", "/file"])).stdout.toString(), "5");
});

test("unknown conversions retain format and output limits", async t => {
  const run = await fixture(t, 8);
  for (const [format, error] of [
    ["%+", "invalid stat format directive"],
    ["%5", "invalid stat format directive"],
    ["%.2", "invalid stat format directive"],
    ["%1%", "invalid stat format directive"],
    ["%5%", "invalid stat format directive"],
    ["%9Q", "width limit"],
    ["%.9_", "precision limit"],
    ["%9*", "width limit"],
    ["%.9.", "precision limit"],
    ["%*".repeat(9), "output limit"],
    ["%999999999999999999999Q", "width limit"],
    ["%Q".repeat(9), "output limit"],
  ]) {
    const result = await run(["--printf", format!, "/file"]);
    assert.equal(result.exitCode, 1, format);
    assert.equal(result.stdout.length, 0, format);
    assert.ok(result.stderr.toString().includes(error!), result.stderr.toString());
  }
  assert.deepEqual(await run(["--printf", "%Q".repeat(8), "/file"]), {
    exitCode: 0, stdout: Buffer.from("????????"), stderr: Buffer.alloc(0),
  });
});
