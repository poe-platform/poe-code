import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts";
import { yieldTurn } from "safe-bash-contracts/yield";
import { afterEach, expect, test, vi } from "vitest";
import { createWdiffCommand } from "./index.js";

vi.mock("safe-bash-contracts/yield", async importOriginal => ({
  ...await importOriginal<typeof import("safe-bash-contracts/yield")>(),
  yieldTurn: vi.fn(async (signal: AbortSignal) => { signal.throwIfAborted(); }),
}));
afterEach(() => { vi.mocked(yieldTurn).mockClear(); });

async function comparison(old: Uint8Array, next: Uint8Array, args = ["old", "new"]) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/old", old);
  await writeFuseFile(fs, "/new", next);
  const controller = new AbortController();
  const reserve = vi.fn(() => () => {});
  const stdout = vi.fn(async (_bytes: Uint8Array) => {});
  const stderr = vi.fn(async (_bytes: Uint8Array) => {});
  const context: CommandContext = {
    command: "wdiff", args: createCommandArguments(args).args,
    cwd: "/", env: {}, fs, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { write: stdout },
    stderr: { write: stderr }, memoryBudget: { reserve },
  };
  return { context, controller, reserve, stdout, stderr };
}

test.each([false, true])("rejects dense inputs after byte scanning without tokenization (diff: %s)", async diff => {
  const bytes = new TextEncoder().encode((diff ? " a\n" : "a ").repeat(16384));
  const { context, reserve, stdout, stderr } = await comparison(bytes, bytes, diff ? ["-dis", "old"] : ["-is", "old", "new"]);
  await expect(createWdiffCommand().execute(context)).rejects.toThrow("wdiff: matrix cell limit exceeded");
  // Three routing chunks plus two chunks per routed side, or two chunks per file.
  expect(yieldTurn).toHaveBeenCalledTimes(diff ? 7 : 4);
  expect(reserve).not.toHaveBeenCalled();
  expect(stdout).not.toHaveBeenCalled();
  expect(stderr).not.toHaveBeenCalled();
});

test.each([
  { old: "", next: "", flags: [], cells: 1, expected: "" },
  { old: " \t\r\n", next: "\v\f\r\n", flags: [], cells: 1, expected: "\v\f\r\n" },
  { old: "A\tB\nC\vD\fE\rF G\r\n", next: "a\tb\nc\vd\fe\rf g\r\n", flags: ["-i"], cells: 64, expected: "a\tb\nc\vd\fe\rf g\r\n" },
  { old: "\xff\x00\xa0A\x08B\x0eC\x1fD\r\n", next: "\xff\x00\xa0a\x08b\x0ec\x1fd\r\n", flags: ["-i"], cells: 4, expected: "\xff\x00\xa0a\x08b\x0ec\x1fd\r\n" },
  { old: "ONE\r\n", next: "one\r\n", flags: ["-is"], cells: 4, expected: "one\r\nold: 1 word  1 100% common  0 0% deleted  0 0% changed\n" + "new: 1 word  1 100% common  0 0% inserted  0 0% changed\n" },
  { old: "-ONE\r\n+one\r\n", next: "", flags: ["-dis"], cells: 4, expected: "\none\r\n(null): 1 word  1 100% common  0 0% deleted  0 0% changed\n(null): 1 word  1 100% common  0 0% inserted  0 0% changed\n" },
  { old: "", next: "", flags: ["-d"], cells: 1, expected: "" },
])("admits exactly $cells cells with flags $flags and byte input $old", async ({ old, next, flags, cells, expected }) => {
  const args = flags.some(flag => flag.includes("d")) ? [...flags, "old"] : [...flags, "old", "new"];
  const { context, reserve, stdout } = await comparison(Buffer.from(old, "latin1"), Buffer.from(next, "latin1"), args);
  await expect(createWdiffCommand({ limits: { maxMatrixCells: cells - 1 } }).execute(context)).rejects.toThrow("matrix cell limit");
  expect(reserve).not.toHaveBeenCalled();
  expect(stdout).not.toHaveBeenCalled();
  for (const cap of [cells, Infinity]) {
    stdout.mockClear();
    expect(await createWdiffCommand({ limits: { maxMatrixCells: cap, maxInputBytes: Infinity } }).execute(context)).toEqual({ exitCode: 0 });
    expect(Buffer.concat(stdout.mock.calls.map(([bytes]) => bytes))).toEqual(Buffer.from(expected, "latin1"));
  }
});

test.each([16383, 16384, 16385])("counts word transitions across chunk boundaries at %s", async offset => {
  for (const separator of [0, 9, 10, 11, 12, 13, 32, 160, 255]) {
    const input = new Uint8Array(offset + 2).fill(65);
    input[offset] = separator;
    const cells = separator === 32 || (separator >= 9 && separator <= 13) ? 9 : 4;
    const { context, stdout } = await comparison(input, input);
    await expect(createWdiffCommand({ limits: { maxMatrixCells: cells - 1 } }).execute(context)).rejects.toThrow("matrix cell limit");
    expect(stdout).not.toHaveBeenCalled();
    expect(await createWdiffCommand({ limits: { maxMatrixCells: cells } }).execute(context)).toEqual({ exitCode: 0 });
    expect(Buffer.concat(stdout.mock.calls.map(([bytes]) => bytes))).toEqual(Buffer.from(input));
  }
});

test("reads the second operand before refusing the word count", async () => {
  const { context, reserve, stdout, stderr } = await comparison(new TextEncoder().encode("a ".repeat(16384)), new Uint8Array(), ["old", "missing"]);
  expect(await createWdiffCommand({ limits: { maxMatrixCells: 1 } }).execute(context)).toEqual({ exitCode: 2 });
  expect(Buffer.concat(stderr.mock.calls.map(([bytes]) => bytes)).toString()).toContain("wdiff: missing: ENOENT:");
  expect(yieldTurn).toHaveBeenCalledTimes(2);
  expect(reserve).not.toHaveBeenCalled();
  expect(stdout).not.toHaveBeenCalled();
});

test.each([1, 3])("allows cancellation during operand byte scan %s", async checkpoint => {
  const input = new TextEncoder().encode("a ".repeat(16384));
  const { context, controller, reserve, stdout } = await comparison(input, input);
  const reason = new Error("cancel byte scan");
  for (let step = 1; step < checkpoint; step++) vi.mocked(yieldTurn).mockImplementationOnce(async () => {});
  vi.mocked(yieldTurn).mockImplementationOnce(async () => { controller.abort(reason); controller.signal.throwIfAborted(); });
  await expect(createWdiffCommand().execute(context)).rejects.toBe(reason);
  expect(yieldTurn).toHaveBeenCalledTimes(checkpoint);
  expect(reserve).not.toHaveBeenCalled();
  expect(stdout).not.toHaveBeenCalled();
});
