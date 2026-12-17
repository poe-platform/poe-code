import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createPrintfCommand, formatPrintf } from "./index.js";

function fixture(args: string[]) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context: CommandContext = {
    command: "printf", args, cwd: "/", env: { count: "original", value: "original" },
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(new Uint8Array()),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    signal: new AbortController().signal,
  };
  return { context, stdout, stderr };
}

for (const [args, output, diagnostic] of [
  [["before%n after", "count"], "before", "%n requires a shell variable assignment handler"],
  [["%n", "count"], "", "%n requires a shell variable assignment handler"],
  [["-v", "value", "%s", "assigned"], "", "-v requires shell variable assignment support"],
  [["-vvalue", "%s", "assigned"], "", "-v requires shell variable assignment support"],
] as const) {
  test(`standalone printf reports unsupported assignment: ${args.join(" ")}`, async () => {
    const run = fixture([...args]);
    assert.deepEqual(await createPrintfCommand().execute(run.context), { exitCode: 1 });
    assert.equal(Buffer.concat(run.stdout).toString(), output);
    assert.equal(Buffer.concat(run.stderr).toString(), `printf: ${diagnostic}\n`);
    assert.deepEqual(run.context.env, { count: "original", value: "original" });
  });
}

for (const [args, output] of [
  [["%s:%04d", "value", "7"], "value:0007"],
  [["--", "-v"], "-v"],
  [["%%n:%s", "-v"], "%n:-v"],
  [["before%n after"], "before after"],
] as const) {
  test(`standalone printf preserves ordinary formatting: ${args.join(" ")}`, async () => {
    const run = fixture([...args]);
    assert.deepEqual(await createPrintfCommand().execute(run.context), { exitCode: 0 });
    assert.equal(Buffer.concat(run.stdout).toString(), output);
    assert.equal(Buffer.concat(run.stderr).toString(), "");
    assert.deepEqual(run.context.env, { count: "original", value: "original" });
  });
}

test("the shell formatter assigns byte counts through its supplied handler", async () => {
  const run = fixture(["%s%n", "é", "count", "abc", "count"]);
  const assignments: [string, number, string][] = [];
  assert.deepEqual(await formatPrintf(run.context, undefined, async (name, count) => {
    assignments.push([name, count, Buffer.concat(run.stdout).toString()]);
  }), { exitCode: 0 });
  assert.deepEqual(assignments, [["count", 2, "é"], ["count", 3, "éabc"]]);
  assert.equal(Buffer.concat(run.stderr).toString(), "");
});
