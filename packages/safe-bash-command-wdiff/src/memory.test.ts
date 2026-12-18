import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { expect, test, vi } from "vitest";
import { createWdiffCommand } from "./index.js";

async function comparison(old = "a b c d", next = old, args = ["old", "new"]) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/old", new TextEncoder().encode(old));
  await writeFuseFile(fs, "/new", new TextEncoder().encode(next));
  const release = vi.fn();
  const reserve = vi.fn((_bytes: number) => release);
  const stdout = vi.fn(async (_bytes: Uint8Array) => { expect(release).not.toHaveBeenCalled(); });
  const controller = new AbortController();
  const context: CommandContext = {
    command: "wdiff", args: createCommandArguments(args).args,
    cwd: "/", env: {}, fs, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { write: stdout },
    stderr: { async write() {} }, memoryBudget: { reserve },
  };
  return { context, controller, reserve, release, stdout };
}

test("refuses comparison memory before producing output and preserves the host error", async () => {
  const { context, reserve, release, stdout } = await comparison();
  const reason = new Error("host memory exhausted");
  reserve.mockImplementation(() => { throw reason; });
  await expect(createWdiffCommand({ limits: { maxMatrixCells: 25 } }).execute(context)).rejects.toBe(reason);
  expect(reserve).toHaveBeenCalledOnce();
  expect(stdout).not.toHaveBeenCalled();
  expect(release).not.toHaveBeenCalled();
});

test("reserves the rolling row and packed decisions and releases after output", async () => {
  const { context, reserve, release, stdout } = await comparison();
  expect(await createWdiffCommand({ limits: { maxMatrixCells: 25 } }).execute(context)).toEqual({ exitCode: 0 });
  expect(reserve.mock.calls).toEqual([[22]]);
  expect(stdout.mock.calls).toEqual([[new TextEncoder().encode("a b c d")]]);
  expect(release).toHaveBeenCalledOnce();
});

test("keeps the logical matrix cell limit independent of the memory budget", async () => {
  const { context, reserve, release, stdout } = await comparison();
  await expect(createWdiffCommand({ limits: { maxMatrixCells: 24 } }).execute(context)).rejects.toThrow("matrix cell limit");
  expect(reserve).not.toHaveBeenCalled();
  expect(release).not.toHaveBeenCalled();
  expect(stdout).not.toHaveBeenCalled();
});

test("releases comparison memory once if allocating the comparison row fails", async () => {
  const { context, reserve, release, stdout } = await comparison();
  const reason = new RangeError("allocation failed");
  reserve.mockImplementation(() => {
    vi.stubGlobal("Uint32Array", function () { throw reason; });
    return release;
  });
  try {
    await expect(createWdiffCommand().execute(context)).rejects.toBe(reason);
  } finally { vi.unstubAllGlobals(); }
  expect(reserve).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledOnce();
  expect(stdout).not.toHaveBeenCalled();
});

test("releases comparison memory once when the output sink fails", async () => {
  const { context, reserve, release, stdout } = await comparison();
  const reason = new Error("sink failed");
  stdout.mockRejectedValue(reason);
  await expect(createWdiffCommand().execute(context)).rejects.toBe(reason);
  expect(reserve).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledOnce();
});

test("releases comparison memory once on cancellation during matrix work", async () => {
  const { context, controller, reserve, release, stdout } = await comparison();
  const reason = new Error("cancel comparison");
  registerYieldCheckpoint(controller.signal, () => {
    if (reserve.mock.calls.length) controller.abort(reason);
  });
  await expect(createWdiffCommand().execute(context)).rejects.toBe(reason);
  expect(reserve).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledOnce();
  expect(stdout).not.toHaveBeenCalled();
});

test("releases comparison memory once on cancellation during output", async () => {
  const { context, controller, release, stdout } = await comparison();
  const reason = new Error("cancel output");
  stdout.mockImplementation(async () => { controller.abort(reason); });
  await expect(createWdiffCommand().execute(context)).rejects.toBe(reason);
  expect(release).toHaveBeenCalledOnce();
});

// Preserve deletion-first ties and decisions across packed-byte boundaries.
test.each([
  ["a b", "b a", "[-a-]b {+a+}", 1],
  ["a b c a b", "b a c b a", "[-a-]b [-c-] a {+c+} b {+a+}", 1],
  ["", "a b c", "{+a b c+}", 1],
  ["a b c", "", "[-a b c-]", 1],
  ["", "", "", 0],
])("preserves the edit path for %j to %j", async (old, next, expected, exitCode) => {
  const { context, release, stdout } = await comparison(old, next);
  expect(await createWdiffCommand().execute(context)).toEqual({ exitCode });
  expect(stdout.mock.calls.flatMap(([bytes]) => [...bytes])).toEqual([...new TextEncoder().encode(expected)]);
  expect(release).toHaveBeenCalledOnce();
});

test("retains the common-word count and reservation through statistics output", async () => {
  const { context, release, stdout } = await comparison("a old z\n", "a new z\n", ["-s", "old", "new"]);
  expect(await createWdiffCommand().execute(context)).toEqual({ exitCode: 1 });
  expect(stdout.mock.calls.map(([bytes]) => new TextDecoder().decode(bytes)).join("")).toBe(
    "a [-old-] {+new+} z\n" +
    "old: 3 words  2 67% common  0 0% deleted  1 33% changed\n" +
    "new: 3 words  2 67% common  0 0% inserted  1 33% changed\n",
  );
  expect(release).toHaveBeenCalledOnce();
});

test("checks the owning execution budget before comparing words", async () => {
  const { context, reserve, release, stdout } = await comparison("a ".repeat(182));
  const reason = new Error("execution budget exhausted");
  const checkBudget = vi.fn(() => { throw reason; });
  await expect(createWdiffCommand({ limits: { maxMatrixCells: 33489 } })
    .execute({ ...context, checkBudget })).rejects.toBe(reason);
  expect(checkBudget).toHaveBeenCalledOnce();
  expect(reserve).not.toHaveBeenCalled();
  expect(release).not.toHaveBeenCalled();
  expect(stdout).not.toHaveBeenCalled();
});

test.each([
  [182, 182],
  [1, 65537],
  [0, 32769],
])("checks the execution budget at cooperative comparison checkpoints (%s by %s words)", async (left, right) => {
  const { context, controller, reserve, release, stdout } = await comparison("a ".repeat(left), "a ".repeat(right));
  const reason = new Error("execution budget exhausted during comparison");
  let comparisonYields = 0;
  registerYieldCheckpoint(controller.signal, () => {
    if (reserve.mock.calls.length) comparisonYields++;
  });
  const checkBudget = vi.fn(() => { if (comparisonYields) throw reason; });
  await expect(createWdiffCommand().execute({ ...context, checkBudget })).rejects.toBe(reason);
  expect(comparisonYields).toBe(1);
  expect(checkBudget.mock.calls.length).toBeGreaterThan(1);
  expect(stdout).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledOnce();
});

test("preserves successful comparison output with an owning execution budget", async () => {
  const input = "a ".repeat(182);
  const { context, release, stdout } = await comparison(input);
  const checkBudget = vi.fn();
  expect(await createWdiffCommand({ limits: { maxMatrixCells: 33489 } })
    .execute({ ...context, checkBudget })).toEqual({ exitCode: 0 });
  expect(checkBudget.mock.calls.length).toBeGreaterThan(1);
  expect(stdout.mock.calls).toEqual([[new TextEncoder().encode(input)]]);
  expect(release).toHaveBeenCalledOnce();
});


test("checks the budget before publishing even when there are no words", async () => {
  const { context, release, stdout } = await comparison(" ", "\t");
  const reason = new Error("execution budget exhausted before output");
  const checkBudget = vi.fn().mockImplementationOnce(() => {}).mockImplementation(() => { throw reason; });
  await expect(createWdiffCommand().execute({ ...context, checkBudget })).rejects.toBe(reason);
  expect(stdout).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledOnce();
});
