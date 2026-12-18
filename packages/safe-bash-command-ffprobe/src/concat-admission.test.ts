import { afterEach, expect, it, vi } from "vitest";
import { MediaBudgetTracker, createMediaAstRegistry } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createInputReader } from "./media.js";
import { parseConcatManifest, probeConcat } from "./concat.js";

afterEach(() => vi.restoreAllMocks());

function context(signal = new AbortController().signal): CommandContext {
  return {
    command: "ffprobe", ...createCommandArguments([]), cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write() {} }, stderr: { async write() {} }
  };
}

it("rejects the second concat path before materializing the list or opening inputs", async () => {
  const command = context();
  const budget = new MediaBudgetTracker({ maxConcatInputs: 1 });
  const admission = vi.spyOn(budget, "checkConcatInputs");
  const split = String.prototype.split;
  let allocatedPaths = 0;
  vi.spyOn(String.prototype, "split").mockImplementation(function (this: string, ...args: Parameters<typeof split>) {
    const result = split.apply(this, args);
    if (String(this) === "a|b") allocatedPaths += result.length;
    return result;
  });
  await expect(createInputReader(command, budget)("concat:a|b")).rejects.toThrow("maxConcatInputs");
  expect(allocatedPaths).toBe(0);
  expect(admission.mock.calls).toEqual([[1], [2]]);
  expect(budget.getStats().currentMemoryBytes).toBe(0);
});

for (const maxConcatInputs of [2, undefined]) {
  for (const protocol of ["concat", "concatf"]) it(`${protocol} keeps ordered, quoted and empty entries at cap ${maxConcatInputs}`, async () => {
    const command = context();
    await writeFuseFile(command.fs, "/ a ", Uint8Array.of(1, 2));
    await writeFuseFile(command.fs, "/b c", Uint8Array.of(3, 4));
    await writeFuseFile(command.fs, "/list", new TextEncoder().encode(" \t\r\n' a '\r\nb\\ c \t\n"));
    const budget = new MediaBudgetTracker({ maxConcatInputs });
    const reader = createInputReader(command, budget);
    try {
      expect(await reader(protocol === "concat" ? "concat:|| a ||b c|" : "concatf:list")).toEqual(Uint8Array.of(1, 2, 3, 4));
    } finally { reader.dispose(); }
    expect(budget.getStats().currentMemoryBytes).toBe(0);
  });
}

it("rejects excess concatf entries before reading any child", async () => {
  const command = context();
  await writeFuseFile(command.fs, "/list", new TextEncoder().encode("'a'\nb\\ c"));
  const budget = new MediaBudgetTracker({ maxConcatInputs: 1 });
  await expect(createInputReader(command, budget)("concatf:list")).rejects.toThrow("maxConcatInputs");
  expect(budget.getStats().currentMemoryBytes).toBe(0);
});

it("admits manifest files before token parsing, path validation or child reads", async () => {
  const text = "file a\r\nfile ../b\rfile c\n";
  const budget = new MediaBudgetTracker({ maxConcatInputs: 1 });
  const read = vi.fn();
  const admission = vi.spyOn(budget, "checkConcatInputs");
  const split = String.prototype.split;
  let allocatedLines = 0;
  vi.spyOn(String.prototype, "split").mockImplementation(function (this: string, ...args: Parameters<typeof split>) {
    const result = split.apply(this, args);
    if (String(this).startsWith("file a\nfile")) allocatedLines += result.length;
    return result;
  });
  await expect(probeConcat(new TextEncoder().encode(text), "/list", "/", createMediaAstRegistry([]), read,
    budget, true, false, false, false)).rejects.toThrow("maxConcatInputs");
  expect(allocatedLines).toBe(0);
  expect(admission.mock.calls).toEqual([[1], [2]]);
  expect(read).not.toHaveBeenCalled();
});

it("preserves manifest quoting, line numbers and ordering across line endings", () => {
  const text = "# clips\r\nfile ' a '\rduration 1\nfile b\\ c\r\n";
  expect(parseConcatManifest(text, "/clips", false).segments).toEqual([
    { path: "/clips/ a ", duration: 1, inpoint: undefined, outpoint: undefined },
    { path: "/clips/b c", duration: undefined, inpoint: undefined, outpoint: undefined }
  ]);
  expect(() => parseConcatManifest(text + "unknown", "/clips", false)).toThrow("Line 5: unknown keyword");
});

it("checks CPU during manifest parsing before reading children", async () => {
  const budget = new MediaBudgetTracker();
  vi.spyOn(budget, "checkCpu").mockImplementation(() => { throw new Error("CPU deadline"); });
  const read = vi.fn();
  await expect(probeConcat(new TextEncoder().encode("# comment\nunknown"), "/list", "/", createMediaAstRegistry([]), read,
    budget, true, false, false, false)).rejects.toThrow("CPU deadline");
  expect(read).not.toHaveBeenCalled();
});

it("checks cancellation before concat admission", async () => {
  const controller = new AbortController();
  controller.abort(new Error("cancel parsing"));
  const budget = new MediaBudgetTracker({ maxConcatInputs: 0 });
  await expect(createInputReader(context(controller.signal), budget)("concat:a|b")).rejects.toThrow("cancel parsing");
});
