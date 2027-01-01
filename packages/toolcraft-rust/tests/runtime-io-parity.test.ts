import { beforeEach, expect, it, vi } from "vitest";
import { vol } from "memfs";

vi.mock("node:fs/promises", async () => (await import("memfs")).fs.promises);

import * as native from "../dist/runtime-io.js";
import * as reference from "../../toolcraft/src/runtime/io.js";

beforeEach(() => { vol.reset(); });

it("default filesystem finalization preserves its adapter, results and callback failures", async () => {
  for (const lib of [native, reference]) {
    const fs = lib.createFs();
    const value = {};
    await expect(fs.finalize!(async finalizing => {
      expect(finalizing).toBe(fs);
      return value;
    })).resolves.toBe(value);
    await expect(fs.finalize!(async finalizing => {
      expect(finalizing).toBe(fs);
      await finalizing.writeFile("/finalized", "saved");
      return finalizing.readFile("/finalized");
    })).resolves.toBe("saved");
    const failure = new Error("journal write failed");
    await expect(fs.finalize!(() => { throw failure; })).rejects.toBe(failure);
    await expect(fs.finalize!(async () => { throw failure; })).rejects.toBe(failure);
  }
});

it("default filesystem supports binary files and recursive directory removal", async () => {
  for (const lib of [native, reference]) {
    vol.reset();
    const fs = lib.createFs();
    const bytes = new Uint8Array([0, 255, 128, 10]);
    await expect(fs.mkdir("/output/nested", { recursive: true })).resolves.toBeUndefined();
    await fs.writeFile("/output/nested/input", bytes);
    expect(await fs.readBytes("/output/nested/input")).toEqual(Buffer.from(bytes));
    await fs.rm("/output", { recursive: true });
    expect(await fs.exists("/output")).toBe(false);
    await expect(fs.rm("/missing", { force: true })).resolves.toBeUndefined();
  }
});

it("default filesystem capabilities preserve encoding, stat, writes, rename and removal", async () => {
  const run = async (lib: typeof reference) => {
    vol.reset();
    vol.fromJSON({ "/input": "héllo" });
    const fs = lib.createFs();
    const contents = await fs.readFile("/input");
    const hex = await fs.readFile("/input", "hex");
    const stats = await fs.lstat("/input");
    const written = await fs.writeFile("/output", "next", { flag: "wx", mode: 0o600 });
    await fs.rename("/output", "/renamed");
    const exists = await fs.exists("/renamed");
    await fs.unlink("/renamed");
    return { contents, hex, size: stats.size, file: stats.isFile(), written, exists, removed: !await fs.exists("/renamed") };
  };
  expect(await run(native)).toEqual(await run(reference));
});

it("filesystem operations preserve rejection codes while exists consumes access failures", async () => {
  for (const lib of [native, reference]) {
    vol.fromJSON({ "/input": "before" });
    const fs = lib.createFs();
    await expect(fs.readFile("/missing")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(fs.writeFile("/input", "after", { flag: "wx" })).rejects.toMatchObject({ code: "EEXIST" });
    await expect(fs.rename("/missing", "/target")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(fs.unlink("/missing")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(fs.exists("/missing")).resolves.toBe(false);
    await expect(fs.readFile("/input")).resolves.toBe("before");
  }
});
