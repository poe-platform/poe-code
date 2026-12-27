import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { compileExpression } from "./expression.js";
import { createYqCommand } from "./index.js";

// Recorded from Mike Farah yq 4.53.3 and 4.55.1.
for (const dotted of [false, true]) {
  const path = dotted ? ".a.b." : ".a.b";
  for (const [selector, input, expected] of [
    ["[0]", "a: {b: [one, two]}\n", "one\n"],
    ["[]", "a: {b: [one, two]}\n", "one\ntwo\n"],
    ["[1:]", "a: {b: [one, two]}\n", "- two\n"],
    ['[0] |= "new"', "a: {b: [one, two]}\n", "a: {b: [new, two]}\n"],
    ['[0] |= "new"', "{}\n", "a:\n  b:\n    - new\n"],
  ] as const) test(`yq bracket path: ${path}${selector} on ${input.trim()}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stdout = "", stderr = "", live = 0;
    try {
      const result = await createYqCommand().execute({
        command: "yq", ...createCommandArguments([`${path}${selector}`, "-"]),
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: toByteSource(input),
        memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(live, 0);
      assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
    } finally { await fs.destroy(); }
  });
}

test("yq dotted brackets retain expression byte and depth limits", () => {
  const expression = ".a.b.[0]";
  assert.doesNotThrow(() => compileExpression(expression, { maxExpressionBytes: expression.length, maxExpressionDepth: 2 }));
  assert.throws(() => compileExpression(expression, { maxExpressionBytes: expression.length - 1 }), /expression bytes/u);
  assert.throws(() => compileExpression(expression, { maxExpressionDepth: 1 }), /expression depth/u);
});
