import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, shellValueFromBytes, toByteSource, type ShellValue } from "safe-bash-contracts";
import { evaluateCall } from "./evaluate.js";
import { createExprCommand } from "./index.js";
import { Budget, settings, type ExprLimits } from "./internal.js";

function context(locale = "C", signal = new AbortController().signal) {
  return {
    command: "expr", args: [], cwd: "/", env: { LC_ALL: locale },
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal,
    stdout: { async write() {} }, stderr: { async write() {} },
  };
}

for (const locale of ["C", "POSIX", "C.UTF-8"]) {
  test(`index preserves first-match and empty-input behavior in ${locale}`, async () => {
    const unicode = locale === "C.UTF-8";
    for (const [subject, accept, expected] of [
      ["cabca", "aac", 1], ["xyz", "zzy", 2], ["xyz", "aa", 0],
      ["", "a", 0], ["abc", "", 0], ["", "", 0],
      ["é😀z", "zz", unicode ? 3 : 7],
      ["é😀z", "😀😀", unicode ? 2 : 3],
      ["a€b", "€€", 2],
      ["é", "ê", unicode ? 0 : 1],
      [shellValueFromBytes(Uint8Array.of(255, 254)), shellValueFromBytes(Uint8Array.of(254)), 2],
      [shellValueFromBytes(Uint8Array.of(255)), "�", 0],
      ["�", shellValueFromBytes(Uint8Array.of(255)), 0],
      [shellValueFromBytes(Uint8Array.of(0xe2, 0x82)), shellValueFromBytes(Uint8Array.of(0x82)), 2],
      ["é", shellValueFromBytes(Uint8Array.of(0xa9)), unicode ? 0 : 2],
    ] satisfies [ShellValue, ShellValue, number][]) {
      const carrier = createCommandArguments(["index", subject, accept]);
      let stdout = "", stderr = "";
      const result = await createExprCommand().execute({
        ...context(locale), args: carrier.args, argumentValues: carrier,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ ...result, stdout, stderr }, {
        exitCode: expected ? 0 : 1, stdout: `${expected}\n`, stderr: "",
      });
    }
  });
}

const noMatch = async () => { throw new Error("index must not invoke the regex matcher"); };

for (const locale of ["C", "C.UTF-8"]) {
  test(`index work grows with the sum of operand lengths in ${locale}`, async () => {
    for (const width of [1, 16, 256]) {
      const subject = new TextEncoder().encode("z".repeat(1_000));
      const accept = new TextEncoder().encode((locale === "C" ? "a" : "😀").repeat(width));
      const budget = new Budget(context(locale), settings({ limits: { maxSteps: 8 * (subject.length + accept.length) } }));
      const checkpoint = budget.yield.bind(budget);
      let calls = 0;
      budget.yield = async () => { calls++; await checkpoint(); };
      assert.deepEqual(await evaluateCall("index", [subject, accept], budget, noMatch), { number: 0n, text: "0" });
      assert.ok(calls <= subject.length + accept.length + 1, `${width} candidates required ${calls} checkpoints`);
    }
  });
}

for (const [phase, subject, accept] of [
  ["preparation", "z", "a".repeat(20_000)],
  ["scanning", "z".repeat(20_000), "a"],
] as const) {
  test(`index cooperates with host cancellation during ${phase}`, async () => {
    const controller = new AbortController();
    const reason = new Error("cancelled index");
    const timer = setTimeout(() => controller.abort(reason), 0);
    try {
      const budget = new Budget(context("C", controller.signal), settings({}));
      await assert.rejects(evaluateCall("index", [
        new TextEncoder().encode(subject), new TextEncoder().encode(accept),
      ], budget, noMatch), error => error === reason);
    } finally { clearTimeout(timer); }
  });
}

for (const [limits, subject, accept, message] of [
  [{ maxSteps: 32 }, "z", "a".repeat(100), "evaluation work limit exceeded"],
  [{ maxSteps: 32 }, "z".repeat(100), "a", "evaluation work limit exceeded"],
  [{ maxStringBytes: 8 }, "z", "ab", "string allocation limit exceeded"],
] satisfies [Partial<ExprLimits>, string, string, string][]) {
  test(`index enforces ${JSON.stringify(limits)} for ${subject.length}/${accept.length} bytes`, async () => {
    const budget = new Budget(context(), settings({ limits }));
    await assert.rejects(evaluateCall("index", [
      new TextEncoder().encode(subject), new TextEncoder().encode(accept),
    ], budget, noMatch), { message, exitCode: 3 });
  });
}

test("index lookup allocation counts distinct characters", async () => {
  const budget = new Budget(context(), settings({ limits: { maxStringBytes: 8 } }));
  assert.deepEqual(await evaluateCall("index", [
    new TextEncoder().encode("z"), new TextEncoder().encode("a".repeat(256)),
  ], budget, noMatch), { number: 0n, text: "0" });
});
