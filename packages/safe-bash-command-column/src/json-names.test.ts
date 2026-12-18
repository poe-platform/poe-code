import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { createColumnCommand } from "./index.js";
import { ColumnBudget } from "./internal.js";
import { settings, type ColumnLimits } from "./options.js";
import { jsonOutput } from "./table.js";

function fixture(limits: Partial<ColumnLimits> = {}, signal = new AbortController().signal) {
  let stdout = "", stderr = "";
  const context: CommandContext = {
    command: "column", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal, stdin: toByteSource("x\n"),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  };
  return { context, budget: new ColumnBudget(context, settings({ limits })), output: () => ({ stdout, stderr }) };
}

const rows = [[{ text: "x", width: 1 }]];
for (const target of ["column", "table"]) {
  for (const character of ["A", "Ä", "😀", '"', "\\"]) {
    test(`JSON ${target} name work grows with ${JSON.stringify(character)}`, async t => {
      const used: number[] = [];
      for (const length of [1, 64, 1024]) {
        const name = character.repeat(length);
        const names = [target === "column" ? name : "A"], table = target === "table" ? name : "T";
        const full = fixture();
        const work = t.mock.method(full.budget, "work");
        await jsonOutput(rows, names, table, full.budget);
        used.push(work.mock.calls.reduce((sum, call) => sum + call.arguments[0], 0));
        const bounded = fixture({ maxSteps: 16 });
        if (length === 1) await jsonOutput(rows, names, table, bounded.budget);
        else {
          await assert.rejects(jsonOutput(rows, names, table, bounded.budget), { message: "EFBIG: column work limit exceeded" });
          assert.equal(bounded.output().stdout, "");
        }
      }
      assert.ok(used[0]! < used[1]! && used[1]! < used[2]!, `charged work: ${used}`);
    });
  }

  test(`column command enforces JSON ${target} name work and byte limits`, async () => {
    for (const length of [1, 1024]) {
      const args = ["-J", "-N", target === "column" ? "A".repeat(length) : "A", "-n", target === "table" ? "T".repeat(length) : "T"];
      const run = fixture();
      const result = await createColumnCommand({ limits: { maxSteps: 32 } }).execute({ ...run.context, args });
      assert.equal(result.exitCode, length === 1 ? 0 : 1);
      if (length > 1) assert.ok(run.output().stderr.includes("work limit exceeded"));
    }
    for (const limits of [{ maxArgumentBytes: 16 }, { maxOutputBytes: 16 }]) {
      const run = fixture();
      const result = await createColumnCommand({ limits }).execute({ ...run.context, args: ["-J", "-N", target === "column" ? "Ä".repeat(64) : "A", "-n", target === "table" ? "Ä".repeat(64) : "T"] });
      assert.equal(result.exitCode, 1);
      assert.ok(run.output().stderr.includes("limit exceeded"));
      assert.ok(Buffer.byteLength(run.output().stdout) <= 16);
    }
  });

  test(`JSON ${target} name cancellation happens before output within a work quantum`, async t => {
    for (const preaborted of [true, false]) {
      const controller = new AbortController(), reason = new Error("cancel JSON names");
      const run = fixture({}, controller.signal);
      const work = t.mock.method(run.budget, "work");
      if (preaborted) controller.abort(reason);
      else registerYieldCheckpoint(controller.signal, () => controller.abort(reason));
      const name = "A".repeat(16_384);
      await assert.rejects(jsonOutput(rows, [target === "column" ? name : "A"], target === "table" ? name : "T", run.budget), error => error === reason);
      assert.equal(run.output().stdout, "");
      const charged = work.mock.calls.reduce((sum, call) => sum + call.arguments[0], 0);
      assert.ok(charged <= 2049, `work before cancellation: ${charged}`);
    }
  });
}

test("JSON name normalization preserves ASCII-only case folding and JSON escaping across chunks", async () => {
  const names = ['AÄ😀"\\\n\t\ud800', "A".repeat(1023) + "😀Z", "A".repeat(1024) + "\udc00"];
  const expected = ['aÄ😀"\\\n\t\ud800', "a".repeat(1023) + "😀z", "a".repeat(1024) + "\udc00"];
  const run = fixture();
  await jsonOutput(rows, names, names[0]!, run.budget);
  assert.equal(run.output().stdout, `{\n   ${JSON.stringify(expected[0])}: [\n      {\n         ${JSON.stringify(expected[0])}: "x",\n         ${JSON.stringify(expected[1])}: null,\n         ${JSON.stringify(expected[2])}: null\n      }\n   ]\n}\n`);
});
