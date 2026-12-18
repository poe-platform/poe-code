import * as filesystem from "@poe-code/safe-fs/core";
import { expect, it, vi } from "vitest";
import { help } from "./options.js";
import { run } from "./test-support.js";

vi.mock("@poe-code/safe-fs/core", async importOriginal => ({
  ...await importOriginal<typeof filesystem>()
}));

it.each([1, new TextEncoder().encode(help).length - 1])(
  "rejects help exceeding a %i-byte output budget and destroys its filesystem scope",
  async maxOutputBytes => {
    const scope = filesystem.scopeFuseFileSystem;
    const destroy = vi.fn<() => Promise<void>>();
    const scoped = vi.spyOn(filesystem, "scopeFuseFileSystem").mockImplementation((...args) => {
      const fs = scope(...args);
      destroy.mockImplementation(() => fs.destroy());
      return { ...fs, destroy };
    });
    try {
      const result = await run(["--help"], {}, "", { maxOutputBytes });
      expect(new TextEncoder().encode(result.stdout).length).toBeLessThanOrEqual(maxOutputBytes);
      expect(result.stdout).toBe("");
      expect(result.exitCode).toBe(2);
      expect(result.stderr).toBe("ast-grep: output byte limit exceeded\n");
      expect(destroy).toHaveBeenCalledOnce();
    } finally {
      scoped.mockRestore();
    }
  }
);

it("writes complete help with an exactly sufficient UTF-8 byte budget", async () => {
  const result = await run(["--help"], {}, "", {
    maxOutputBytes: new TextEncoder().encode(help).length
  });
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toBe(help);
  expect(result.stderr).toBe("");
});

it.each([
  ["ast-grep", "-h"],
  ["sg", "--help"]
])("enforces the help output budget for %s %s", async (command, flag) => {
  const result = await run([flag], {}, "", { maxOutputBytes: 1 }, { command });
  expect(result.exitCode).toBe(2);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe(`${command}: output byte limit exceeded\n`);
});
