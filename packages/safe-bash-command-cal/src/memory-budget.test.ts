import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments, type CommandContext } from "safe-bash-contracts";
import { createCalCommand, evalSyncCal } from "./index.js";

function recordingBudget() {
  let live = 0, peak = 0;
  const reservations: number[] = [];
  return {
    get live() { return live; },
    get peak() { return peak; },
    reservations,
    reserve(bytes: number) {
      assert.ok(Number.isSafeInteger(bytes) && bytes > 0);
      reservations.push(bytes);
      live += bytes;
      peak = Math.max(peak, live);
      let released = false;
      return () => {
        assert.equal(released, false, "reservation is released exactly once");
        released = true;
        live -= bytes;
      };
    },
  };
}

function fixture(command: string, args: readonly string[]) {
  let stdout = "", writes = 0;
  const controller = new AbortController();
  const budget = recordingBudget();
  const context: CommandContext = {
    command, args: createCommandArguments(args).args, cwd: "/",
    env: { SOURCE_DATE_EPOCH: "1790424000", LC_ALL: "C", TZ: "UTC" },
    fs: createMemoryFuseFileSystem(), stdin: createBytePipe().readable,
    stdout: { async write(bytes) {
      assert.ok(budget.live >= bytes.byteLength, "output stays admitted through the sink write");
      writes++;
      stdout += new TextDecoder().decode(bytes);
    } },
    stderr: { async write() { assert.fail("unexpected diagnostic"); } },
    signal: controller.signal, memoryBudget: budget,
  };
  return { context, controller, budget, get stdout() { return stdout; }, get writes() { return writes; } };
}

const layouts = [
  ["cal", ["-n", "2", "9", "2026"]],
  ["ncal", ["-n", "2", "9", "2026"]],
  ["cal", ["2026"]],
  ["ncal", ["-j", "-w", "2026"]],
] as const;

for (const [command, args] of layouts) {
  test(`${command} ${args.join(" ")} rejects memory before output with the original reason`, async (t) => {
    const padding = t.mock.method(String.prototype, "padStart");
    const run = fixture(command, args);
    const reason = { denied: true };
    let attempts = 0;
    await assert.rejects(async () => createCalCommand().execute({ ...run.context,
      memoryBudget: { reserve() { attempts++; throw reason; } },
    }), error => error === reason);
    assert.equal(attempts, 1);
    assert.equal(padding.mock.callCount(), 0, "no month was rendered before admission");
    assert.equal(run.stdout, "");
    assert.equal(run.writes, 0);
  });

  for (const outcome of ["success", "cancel while rendering", "cancel at sink", "sink failure"] as const) {
    test(`${command} ${args.join(" ")} releases renderer storage on ${outcome}`, async () => {
      const run = fixture(command, args);
      const reason = { outcome };
      let context = run.context;
      if (outcome === "cancel while rendering") {
        context = { ...context, memoryBudget: { reserve(bytes) {
          const release = run.budget.reserve(bytes);
          queueMicrotask(() => run.controller.abort(reason));
          return release;
        } } };
      } else if (outcome !== "success") {
        context = { ...context, stdout: { async write(bytes) {
          await run.context.stdout.write(bytes);
          if (outcome === "sink failure") throw reason;
          run.controller.abort(reason);
        } } };
      }
      const result = createCalCommand().execute(context);
      if (outcome === "success") {
        assert.equal((await result).exitCode, 0);
        assert.equal(run.stdout, evalSyncCal(command, args, "1790424000") + "\n");
      } else {
        await assert.rejects(async () => result, error => error === reason);
        if (outcome === "cancel while rendering") assert.equal(run.stdout, "");
        else assert.equal(run.writes, 1);
      }
      assert.ok(run.budget.peak > 0);
      assert.equal(run.budget.live, 0);
    });
  }
}

for (const command of ["cal", "ncal"] as const) {
  test(`${command} keeps live storage bounded by a row for 1/3/6/12 months`, async (t) => {
    const padding = t.mock.method(String.prototype, "padStart");
    const operations: number[] = [];
    const peaks: number[] = [];
    for (const count of [1, 3, 6, 12]) {
      const before = padding.mock.callCount();
      const run = fixture(command, ["-n", String(count), "1", "2026"]);
      assert.equal((await createCalCommand().execute(run.context)).exitCode, 0);
      assert.equal(run.budget.live, 0);
      assert.equal(run.writes, Math.ceil(count / 3));
      assert.equal(run.budget.reservations.length, run.writes);
      peaks.push(run.budget.peak);
      operations.push(padding.mock.callCount() - before);
      assert.ok(operations.at(-1)! > 0 && operations.at(-1)! <= count * operations[0]! * 2, "rendering work grows linearly with months");
    }
    assert.ok(peaks[0]! < peaks[1]!);
    assert.equal(peaks[1], peaks[2]);
    assert.equal(peaks[2], peaks[3]);
  });
}

test("cal waits for the sink before admitting or rendering another row", async () => {
  const run = fixture("cal", ["-n", "6", "1", "2026"]);
  let resume!: () => void;
  let started!: () => void;
  const pending = new Promise<void>(resolve => { resume = resolve; });
  const writing = new Promise<void>(resolve => { started = resolve; });
  const execution = createCalCommand().execute({ ...run.context, stdout: { async write(bytes) {
    await run.context.stdout.write(bytes);
    started();
    await pending;
  } } });
  await Promise.race([writing, execution]);
  try {
    assert.equal(run.budget.reservations.length, 1);
    assert.equal(run.budget.live, run.budget.peak);
    assert.equal(run.writes, 1);
  } finally { resume(); }
  assert.equal((await execution).exitCode, 0);
  assert.equal(run.writes, 2);
  assert.equal(run.budget.live, 0);
});
