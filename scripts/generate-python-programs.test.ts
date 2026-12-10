import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";

const platform = vi.hoisted(() => ({ os: 3 }));
vi.mock("node:fs/promises", async importOriginal => ({
  ...await importOriginal<typeof import("node:fs/promises")>(),
  writeFile: vi.fn()
}));
vi.mock("node:zlib", async importOriginal => {
  const zlib = await importOriginal<typeof import("node:zlib")>();
  return {
    ...zlib,
    gzipSync: (...args: Parameters<typeof zlib.gzipSync>) => {
      const bytes = zlib.gzipSync(...args);
      bytes[9] = platform.os;
      return bytes;
    }
  };
});

it("generates the same Python source on Unix and macOS", async () => {
  const outputs = [];
  for (const os of [3, 19]) {
    platform.os = os;
    vi.mocked(writeFile).mockClear();
    vi.resetModules();
    await import("../packages/safe-bash-command-python/scripts/generate-package-program.mjs");
    outputs.push(vi.mocked(writeFile).mock.calls.map(([path, contents]) => ({
      path: String(path),
      hash: createHash("sha256").update(String(contents)).digest("hex")
    })));
  }
  expect(outputs[0]).toHaveLength(6);
  expect(outputs[1]).toEqual(outputs[0]);
});
