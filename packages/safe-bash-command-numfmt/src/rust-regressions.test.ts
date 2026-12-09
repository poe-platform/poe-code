import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createNumfmtCommand } from "./index.js";

async function runTrace(onError: (text: string) => void = () => {}, signal = new AbortController().signal) {
  let stdout = "";
  let stderr = "";
  const result = await createNumfmtCommand().execute({
    command: "numfmt", args: ["---debug", "--to=si", "--format=%.127f", "1000"],
    cwd: "/", env: { LC_ALL: "C" }, fs: createMemoryFuseFileSystem(),
    stdin: (async function* () {})(), signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) {
      const text = new TextDecoder().decode(bytes);
      stderr += text;
      onError(text);
    } },
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

test("developer trace retains scaling metadata before a precision preparation failure", async () => {
  assert.deepEqual(await runTrace(), {
    exitCode: 1,
    stdout: "",
    stderr: `format String:
  input: '%.127f'
  grouping: no
  padding width: 0
  alignment: Right
  prefix: ''
  suffix: ''
setting Auto-Padding to 0 characters
simple_strtod_human:
  input string: '1000'
  locale decimal-point: '.'
  MAX_UNSCALED_DIGITS: 18
  parsed numeric value: 1000.000000
  input precision = 0
  suffix power=1000^0 = 1.000000
  returning value: 1000.000000 (1000)
double_to_human:
  scaled value to 1.000000 * 1000 ^ 1
  after rounding, value=1.000000 * 1000 ^ 1
numfmt: failed to prepare value '1.000000' for printing
`,
  });
});

test("developer trace sink failures escape before the precision diagnostic", async () => {
  const reason = new Error("trace sink failed");
  await assert.rejects(runTrace(text => {
    if (text.includes("  scaled value to ")) throw reason;
  }), error => error === reason);
});

test("cancellation during a failed preparation trace preserves the caller reason", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel during trace");
  await assert.rejects(runTrace(text => {
    if (text.includes("  scaled value to ")) controller.abort(reason);
  }, controller.signal), error => error === reason);
});
