import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, FsError, type CommandContext } from "safe-bash-contracts";
import { Budget, command, encode, Inputs, settings } from "./table-text/internal.js";

function fixture(checkBudget?: () => void, rows = 4096) {
  const controller = new AbortController();
  const reads = { started: false, closed: false };
  const output: Uint8Array[] = [];
  const diagnostics: Uint8Array[] = [];
  const values = createCommandArguments([]);
  const context: CommandContext = {
    command: "comm", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(),
    stdin: (async function* () {
      reads.started = true;
      try { yield encode("a\n".repeat(rows)); }
      finally { reads.closed = true; }
    })(),
    stdout: { async write(bytes) { output.push(bytes.slice()); } },
    stderr: { async write(bytes) { diagnostics.push(bytes.slice()); } },
    signal: controller.signal,
    ...(checkBudget && { checkBudget }),
  };
  return { context, controller, reads, output, diagnostics };
}

const copy = command("comm", settings({}), async (context, budget) => {
  const inputs = new Inputs(context, budget, 10);
  try {
    const reader = await inputs.open("-");
    for (;;) {
      const row = await reader.next();
      if (row === undefined) break;
      await budget.output([row, encode("\n")]);
    }
    return { exitCode: 0 };
  } finally { await inputs.close(); }
});

for (const abort of [false, true]) {
  test(`owning budget denies admission before data work (abort=${abort})`, async () => {
    const reason = new Error("owning budget exhausted");
    let calls = 0;
    const result = fixture(() => {
      calls++;
      if (abort) result.controller.abort(new Error("separate abort reason"));
      throw reason;
    }, 1);
    await assert.rejects(async () => copy.execute(result.context), error => error === reason);
    assert.equal(calls, 1);
    assert.equal(result.reads.started, false);
    assert.deepEqual(result.output, []);
    assert.deepEqual(result.diagnostics, []);
  });

  test(`owning budget stops repeated rows and closes readers (abort=${abort})`, async () => {
    const reason = new Error("owning budget exhausted");
    let calls = 0;
    let stopped = false;
    const result = fixture(() => {
      calls++;
      // Throw only once: cleanup must retain this reason without flushing rows.
      if (calls >= 6 && result.reads.started && !stopped) {
        stopped = true;
        if (abort) result.controller.abort(new Error("separate abort reason"));
        throw reason;
      }
    });
    await assert.rejects(async () => copy.execute(result.context), error => error === reason);
    assert.equal(result.reads.closed, true);
    assert.ok(result.output.length <= 1);
    assert.deepEqual(result.diagnostics, []);
  });
}

test("owning budget checks repeated steps independently of signal checkpoints", async () => {
  let calls = 0;
  const { context } = fixture(() => { calls++; });
  const budget = new Budget(context, settings({}));
  for (let i = 0; i < 2048; i++) await budget.step();
  assert.ok(calls >= 2);
});

test("owning budget rejection stops direct steps with the original reason", async () => {
  const reason = new Error("step budget exhausted");
  let calls = 0;
  const { context } = fixture(() => { if (++calls === 2) throw reason; });
  const budget = new Budget(context, settings({}));
  await assert.rejects(async () => {
    for (let i = 0; i < 2048; i++) await budget.step();
  }, error => error === reason);
});

test("local step ceiling still permits exactly maxSteps steps", () => {
  const { context } = fixture(() => {});
  const budget = new Budget(context, settings({ limits: { maxSteps: 2 } }));
  budget.step();
  budget.step();
  assert.throws(() => budget.step(), error => error instanceof FsError && error.code === "EFBIG");
});

test("the 1024th step yields to host cancellation with a frozen clock", async t => {
  t.mock.method(Date, "now", () => 0);
  const { context, controller } = fixture(() => {});
  const budget = new Budget(context, settings({}));
  const reason = new Error("host cancellation");
  for (let i = 0; i < 1023; i++) assert.equal(budget.step(), undefined);
  const abort = setImmediate(() => controller.abort(reason));
  try {
    await assert.rejects(async () => budget.step(), error => error === reason);
    assert.equal(budget.steps, 1024);
  } finally { clearImmediate(abort); }
});
