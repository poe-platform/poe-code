import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSeqCommand } from "./index.js";

// GNU seq's documented infinity operands; bounded prefixes recorded with LC_ALL=C.
for (const [args, output, bounded] of [
  [["1", "inf"], "1\n2\n3", true],
  [["1", "+INFINITY"], "1\n2\n3", true],
  [["3", "-1", "-inf"], "3\n2\n1", true],
  [["1.00", "inf"], "1.00\n2.00\n3.00", true],
  [["-w", "01", "inf"], "01\n02\n03", true],
  [["-f", "%.1f", "1", "inf"], "1.0\n2.0\n3.0", true],
  [["inf", "inf"], "inf\ninf\ninf", true],
  [["--", "-inf", "2"], "-inf\n-inf\n-inf", true],
  [["1", "inf", "inf"], "1\ninf\ninf", true],
  [["1", "-inf", "-inf"], "1\n-inf\n-inf", true],
  [["-f", "%+08F", "inf", "inf"], "    +INF\n    +INF\n    +INF", true],
  [["inf", "1"], "", false],
  [["--", "-inf"], "", false],
  [["1", "inf", "3"], "1\n", false],
  [["1", "-inf", "-3"], "1\n", false],
  [["1", "3"], "1\n2\n3\n", false],
] as const) {
  test(`seq infinity: ${args.join(" ")}`, async () => {
    const values = createCommandArguments(args);
    let stdout = "", stderr = "";
    const result = await createSeqCommand({ limits: { maxOutputBytes: bounded ? output.length : 100 } }).execute({
      command: "seq", args: values.args, argumentValues: values, cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.equal(stdout, output);
    assert.equal(result.exitCode, bounded ? 1 : 0, stderr);
    if (bounded) assert.ok(stderr.includes("output limit exceeded"), stderr);
    else assert.equal(stderr, "");
  });
}

for (const args of [["1", "inf"], ["-f", "%g", "1", "inf"]]) {
  for (const maxChunkBytes of [2, Infinity]) {
    test(`seq infinity cancellation: ${args.join(" ")}, chunk ${maxChunkBytes}`, async () => {
      const values = createCommandArguments(args);
      const controller = new AbortController();
      const reason = new Error("consumer stopped");
      let stdout = "", stderr = "";
      await assert.rejects(async () => createSeqCommand({ limits: { maxChunkBytes } }).execute({
        command: "seq", args: values.args, argumentValues: values, cwd: "/", env: {},
        fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); controller.abort(reason); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        signal: controller.signal,
      }), error => error === reason);
      assert.ok(stdout.startsWith("1"));
      assert.equal(stderr, "");
    });
  }
}

for (const [args, limits, diagnostic] of [
  [["1", "inf"], { maxSteps: 4 }, "step limit exceeded"],
  [["-f", "%g", "1", "inf"], { maxSteps: 4 }, "step limit exceeded"],
  [["inf", "inf"], { maxRecordBytes: 2 }, "record limit exceeded"],
  [["100", "inf"], { maxNumericDigits: 2 }, "numeric digit limit exceeded"],
] as const) {
  test(`seq infinity limits: ${diagnostic}, ${args.join(" ")}`, async () => {
    const values = createCommandArguments(args);
    let stderr = "";
    const result = await createSeqCommand({ limits }).execute({
      command: "seq", args: values.args, argumentValues: values, cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.equal(result.exitCode, 1);
    assert.ok(stderr.includes(diagnostic), stderr);
  });
}
