import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ESLint } from "eslint";
import { vol } from "memfs";
import { main } from "./lint-eslint.mjs";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("node:fs", async () => ({ default: (await import("memfs")).fs }));
vi.mock("node:child_process", () => ({ spawnSync: invoke }));

beforeEach(() => {
  vol.reset();
  vol.fromJSON({
    "/lint-owned/package.json": "{}",
    "/lint-owned/eslint.config.js": "export default [];",
    "/lint-owned/src/current.js": "export const value = 1;"
  });
  invoke.mockReset();
  invoke.mockImplementation((_command: string, args: string[]) => ({
    status: 0,
    stdout: JSON.stringify(args.includes("--rules")
      ? [{ scope: "eslint", value: "no-debugger" }]
      : { number_of_files: 1, diagnostics: [] })
  }));
});
afterEach(() => vi.restoreAllMocks());

it.each([
  { argv: ["--engine=eslint"], native: false },
  { argv: ["--engine", "eslint"], native: false },
  { argv: ["--engine=oxlint"], native: true },
  { argv: ["src", "--engine=eslint"], native: false },
  { argv: ["src", "--engine=oxlint"], native: true },
  { argv: ["src/current.js", "--engine=eslint"], native: false },
  { argv: ["src/current.js", "--engine=oxlint"], native: true },
  { argv: ["src"], native: true },
  { argv: [], native: true }
])("routes $argv to the selected backend", async ({ argv, native }) => {
  const lintText = vi.spyOn(ESLint.prototype, "lintText");
  const stdout = { write: vi.fn() };
  const stderr = { write: vi.fn() };
  // Omit fileSystem to exercise the CLI's default filesystem/engine branch.
  const exitCode = await main({
    argv: [...argv, "--no-cache", "--format=json"],
    root: "/lint-owned",
    loadConfig: async () => ({ default: [
      { ignores: ["eslint.config.js", "out/**"] },
      { files: ["src/*.js"], rules: { "no-debugger": "error" } }
    ] }),
    stdout,
    stderr
  });
  expect(exitCode).toBe(0);
  expect(JSON.parse(stderr.write.mock.calls[0][0])).toMatchObject({
    complete: true, scope: { configured: 1, linted: 1 }, errorCount: 0
  });
  expect(JSON.parse(stdout.write.mock.calls[0][0])).toEqual([
    expect.objectContaining({ filePath: "/lint-owned/src/current.js", messages: [] })
  ]);
  if (native) {
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke.mock.calls[0][1]).toEqual([
      expect.stringContaining("/bin/oxlint"), "--rules", "--format=json"
    ]);
    expect(invoke.mock.calls[1][1]).toContain("subjects/0/0.js");
    expect(lintText).not.toHaveBeenCalled();
  } else {
    expect(invoke).not.toHaveBeenCalled();
    expect(lintText).toHaveBeenCalledExactlyOnceWith("export const value = 1;", {
      filePath: "/lint-owned/src/current.js", warnIgnored: false
    });
  }
});
