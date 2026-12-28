import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { Budget, settings } from "./internal.js";
import { createExprCommand } from "./index.js";

function context(args: readonly string[]): CommandContext {
  return {
    command: "expr", args, cwd: "/", env: { LC_ALL: "C" },
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
    signal: new AbortController().signal,
    stdout: { async write() {} }, stderr: { async write() {} },
  };
}

for (const option of ["--he", "--ver"]) {
  test(`expr checks argument limits before dispatching ${option}`, async () => {
    let stderr = "";
    const result = await createExprCommand({ limits: { maxArgumentBytes: 1 } }).execute({
      ...context([option]),
      stdout: { async write() { assert.fail("rejected expr wrote stdout"); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
    });
    assert.deepEqual({ ...result, stderr }, { exitCode: 3, stderr: "expr: aggregate argument bytes limit exceeded\n" });
  });

  test(`expr preserves cancellation before dispatching ${option}`, async () => {
    const reason = new Error("cancelled expr");
    await assert.rejects(async () => createExprCommand().execute({
      ...context([option]), signal: AbortSignal.abort(reason),
      stdout: { async write() { assert.fail("cancelled expr wrote stdout"); } },
      stderr: { async write() { assert.fail("cancelled expr wrote stderr"); } },
    }), error => error === reason);
  });
}

for (const count of [8, 16]) {
  for (const owned of [false, true]) {
    test(`expr rejects ${count} ${owned ? "owned" : "raw"} arguments before reading operands`, () => {
      const values = Array<string>(count).fill("x");
      const carrier = owned ? createCommandArguments(values) : undefined;
      let reads = 0;
      const args = new Proxy(carrier?.args ?? values, {
        get(target, property, receiver) {
          if (typeof property === "string" && Number.isInteger(Number(property))) reads++;
          return Reflect.get(target, property, receiver);
        },
      });
      const invocation = context(args);
      assert.throws(() => {
        const budget = new Budget(carrier ? { ...invocation, argumentValues: carrier } : invocation,
          settings({ limits: { maxNodes: 1 } }));
        budget.arguments();
      }, { message: "argument count limit exceeded", exitCode: 3 });
      assert.equal(reads, 0);
    });
  }
}

for (const owned of [false, true]) {
  test(`expr admits an ordinary ${owned ? "owned" : "raw"} expression`, async () => {
    const args = ["2", "+", "3"];
    const carrier = owned ? createCommandArguments(args) : undefined;
    const invocation = context(carrier?.args ?? args);
    let stdout = "", stderr = "";
    const result = await createExprCommand({ limits: { maxNodes: 3 } }).execute({
      ...invocation, ...(carrier ? { argumentValues: carrier } : {}),
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
    });
    assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: "5\n", stderr: "" });
  });
}

test("expr preserves carrier identity validation for admitted arguments", () => {
  const carrier = createCommandArguments(["x"]);
  assert.throws(() => {
    const budget = new Budget({ ...context(["x"]), argumentValues: carrier }, settings({}));
    budget.arguments();
  }, { name: "TypeError", message: "Command argument identity does not match its carrier" });
});

for (const owned of [false, true]) test(`expr reports ${owned ? "owned" : "raw"} count rejection as a command error`, async () => {
  const args = Array<string>(8).fill("x");
  const carrier = owned ? createCommandArguments(args) : undefined;
  let stderr = "";
  const result = await createExprCommand({ limits: { maxNodes: 1 } }).execute({
    ...context(carrier?.args ?? args), ...(carrier ? { argumentValues: carrier } : {}),
    stdout: { async write() { assert.fail("rejected expr wrote stdout"); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
  });
  assert.deepEqual({ ...result, stderr }, { exitCode: 3, stderr: "expr: argument count limit exceeded\n" });
});
