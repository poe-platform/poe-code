import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { readdirSync, spawnSync } = vi.hoisted(() => ({
  readdirSync: vi.fn(),
  spawnSync: vi.fn()
}));
vi.mock("node:fs", () => ({ readdirSync }));
vi.mock("node:child_process", () => ({ spawnSync }));

const runner = fileURLToPath(new URL("../scripts/test-unit.mjs", import.meta.url));
const packageDirectory = path.dirname(path.dirname(runner));
const files = Array.from({ length: 601 }, (_, i) => `${String(i).padStart(4, "0")}.test.ts`);
const exitCode = process.exitCode;

beforeEach(() => {
  vi.resetModules();
  readdirSync.mockReturnValue([...files].reverse().concat("index.ts", "fixtures"));
  spawnSync.mockReturnValue({ status: 0 });
});

afterEach(() => {
  vi.resetAllMocks();
  process.exitCode = exitCode;
});

it("runs every test exactly once in bounded, sequential processes", async () => {
  await import(runner);
  const batches = spawnSync.mock.calls.map(([, args]) => args.filter((arg: string) => arg.endsWith(".test.ts")));
  expect(batches.flat()).toEqual(files.map(file => `src/${file}`));
  expect(batches.map(batch => batch.length)).toEqual([250, 250, 101]);
  for (const [command, args, options] of spawnSync.mock.calls) {
    expect(command).toBe(process.execPath);
    expect(args).toEqual(expect.arrayContaining(["--import", "tsx", "--test", "--experimental-test-isolation=none"]));
    expect(path.resolve(options.cwd)).toBe(packageDirectory);
    expect(options.stdio).toBe("inherit");
  }
});

it.each([1, 7, null])("stops after a failed batch and preserves status %s", async status => {
  spawnSync.mockReturnValueOnce({ status: 0 }).mockReturnValueOnce({ status });
  await import(runner);
  expect(spawnSync).toHaveBeenCalledTimes(2);
  expect(process.exitCode).toBe(status ?? 1);
});

it("propagates a process launch error without running later batches", async () => {
  const error = new Error("cannot launch node");
  spawnSync.mockReturnValueOnce({ error, status: null });
  await expect(import(runner)).rejects.toThrow(error);
  expect(spawnSync).toHaveBeenCalledTimes(1);
});

it("fails rather than passing silently when no tests are discovered", async () => {
  readdirSync.mockReturnValue(["index.ts"]);
  await expect(import(runner)).rejects.toThrow("No FFmpeg unit tests found");
  expect(spawnSync).not.toHaveBeenCalled();
});
