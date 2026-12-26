import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { createCallerCommand } from "./index.js";

const frame = { line: 12, name: "outer", file: "/script" };

for (const args of [[], ["0"], ["--help"], ["bad"]]) {
  for (const frames of [[], [frame]]) {
    test(`caller checks the execution budget on entry: ${JSON.stringify({ args, frames })}`, async () => {
      const reason = {};
      const context = { args, signal: new AbortController().signal,
        checkBudget() { throw reason; },
        stdout: { write() { assert.fail("budget exhausted before stdout"); } },
        stderr: { write() { assert.fail("budget exhausted before stderr"); } },
      } as unknown as CommandContext;
      await assert.rejects(async () => createCallerCommand({ frames }).execute(context), error => error === reason);
    });
  }
}

for (const { name, args, frames, checks } of [
  { name: "UTF-8 argument", args: ["é".repeat(4096)], frames: [frame], checks: 4 },
  { name: "surrogate-pair argument", args: ["a" + "😀".repeat(2047) + "a"], frames: [], checks: 4 },
  // Six checkpoints cover entry, the argument and its four UTF-8 scan chunks.
  // Index 1 is absent, so only the numeric/whitespace scan can exhaust this budget.
  { name: "decimal digits", args: ["0".repeat(4095) + "1"], frames: [frame], checks: 8 },
  { name: "leading whitespace", args: [" ".repeat(4095) + "1"], frames: [frame], checks: 8 },
  { name: "trailing whitespace", args: ["1" + "\t".repeat(4095)], frames: [frame], checks: 8 },
  { name: "trailing newlines", args: ["1" + "\n".repeat(4095)], frames: [frame], checks: 8 },
  { name: "frame file", args: [], frames: [{ ...frame, file: "é".repeat(4096) }], checks: 4 },
  { name: "frame name", args: ["0"], frames: [{ ...frame, name: "é".repeat(4096) }], checks: 9 },
]) {
  test(`caller checks the execution budget during the ${name} scan`, async () => {
    const reason = {};
    let calls = 0;
    const context = { args, signal: new AbortController().signal,
      checkBudget() { if (++calls === checks) throw reason; },
      stdout: { write() { assert.fail("scan must stop before stdout"); } },
      stderr: { write() { assert.fail("scan must stop before stderr"); } },
    } as unknown as CommandContext;
    await assert.rejects(async () => createCallerCommand({ frames }).execute(context), error => error === reason);
    assert.equal(calls, checks);
  });
}
