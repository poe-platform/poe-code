import { statFusePath, symlinkFusePath } from "@poe-platform/safe-fs/runtime-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fs, resetFs, seedFs, readText } from "../testing/filesystem.js";
const { initMemory } = await import("./init.js");
async function withObjectPrototypeProperties<T>(
  properties: Record<string, unknown>,
  callback: () => Promise<T> | T
): Promise<T> {
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries(properties)) {
    originals.set(key, Object.getOwnPropertyDescriptor(Object.prototype, key));
    Object.defineProperty(Object.prototype, key, {
      configurable: true,
      value,
      writable: true
    });
  }
  try {
    return await callback();
  } finally {
    for (const [key, descriptor] of originals) {
      if (descriptor === undefined) {
        delete (Object.prototype as Record<string, unknown>)[key];
      } else {
        Object.defineProperty(Object.prototype, key, descriptor);
      }
    }
  }
}
describe("initMemory", () => {
  beforeEach(async () => {
    await resetFs();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  it("creates the memory root, pages directory, and empty index and log files", async () => {
    await initMemory("/repo/.poe-code/memory", { fs });
    await expect(statFusePath(fs, "/repo/.poe-code/memory/pages")).resolves.toMatchObject({
      type: "directory"
    });
    await expect(readText("/repo/.poe-code/memory/INDEX.md")).resolves.toBe("# Memory index\n");
    await expect(readText("/repo/.poe-code/memory/LOG.md")).resolves.toBe("");
  });
  it("is idempotent and preserves existing memory content", async () => {
    await seedFs({
      "/repo/.poe-code/memory/INDEX.md": "# Existing index\n",
      "/repo/.poe-code/memory/LOG.md": "- existing log\n",
      "/repo/.poe-code/memory/pages/architecture.md": "# Architecture\n"
    });
    await initMemory("/repo/.poe-code/memory", { fs });
    await expect(readText("/repo/.poe-code/memory/INDEX.md")).resolves.toBe("# Existing index\n");
    await expect(readText("/repo/.poe-code/memory/LOG.md")).resolves.toBe("- existing log\n");
    await expect(readText("/repo/.poe-code/memory/pages/architecture.md")).resolves.toBe(
      "# Architecture\n"
    );
  });
  it("rejects a symlinked memory root before writing scaffold files", async () => {
    await seedFs({
      "/repo/.poe-code/.keep": "",
      "/outside/.keep": ""
    });
    await symlinkFusePath(fs, "/outside", "/repo/.poe-code/memory");
    await expect(initMemory("/repo/.poe-code/memory", { fs })).rejects.toThrow(/symbolic link/i);
    await expect(statFusePath(fs, "/outside/INDEX.md")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(statFusePath(fs, "/outside/LOG.md")).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("rejects a symlinked memory root ancestor before writing scaffold files", async () => {
    await seedFs({
      "/repo/.keep": "",
      "/outside/.keep": ""
    });
    await symlinkFusePath(fs, "/outside", "/repo/.poe-code");
    await expect(initMemory("/repo/.poe-code/memory", { fs })).rejects.toThrow(/symbolic link/i);
    await expect(statFusePath(fs, "/outside/memory/INDEX.md")).rejects.toMatchObject({
      code: "ENOENT"
    });
    await expect(statFusePath(fs, "/outside/memory/LOG.md")).rejects.toMatchObject({
      code: "ENOENT"
    });
  });
  it("removes newly created scaffold artifacts when initialization fails", async () => {
    const create = fs.create!;
    vi.spyOn(fs, "create").mockImplementation(async (...args) => {
      if (new TextDecoder().decode(args[1]).startsWith("LOG.md")) {
        throw new Error("log scaffold failed");
      }
      return create(...args);
    });
    await expect(initMemory("/repo/.poe-code/memory", { fs })).rejects.toThrow(
      "log scaffold failed"
    );
    await expect(statFusePath(fs, "/repo/.poe-code/memory")).rejects.toMatchObject({
      code: "ENOENT"
    });
  });
  it("removes a partially written scaffold file when exclusive creation fails", async () => {
    const create = fs.create!;
    let doomed: import("@poe-platform/safe-fs/contracts").FuseInode | undefined;
    const write = fs.write!;
    vi.spyOn(fs, "create").mockImplementation(async (...args) => {
      if (new TextDecoder().decode(args[1]).startsWith("INDEX.md")) {
        const entry = await create(...args);
        doomed = entry.ino;
        return entry;
      }
      return create(...args);
    });
    vi.spyOn(fs, "write").mockImplementation(async (...args) => {
      if (args[0] === doomed) {
        await write(
          args[0],
          args[1],
          args[2],
          new TextEncoder().encode("# Partial index\n"),
          args[4]
        );
        throw new Error("index scaffold failed");
      }
      return write(...args);
    });
    await expect(initMemory("/repo/.poe-code/memory", { fs })).rejects.toThrow(
      "index scaffold failed"
    );
    await expect(statFusePath(fs, "/repo/.poe-code/memory/INDEX.md")).rejects.toMatchObject({
      code: "ENOENT"
    });
    await expect(statFusePath(fs, "/repo/.poe-code/memory")).rejects.toMatchObject({
      code: "ENOENT"
    });
  });
  it("does not ignore scaffold write failures with inherited existing-path codes", async () => {
    const root = "/repo/.poe-code/memory";
    const create = fs.create!;
    vi.spyOn(fs, "create").mockImplementation(async (...args) => {
      if (new TextDecoder().decode(args[1]).startsWith("INDEX.md")) {
        throw new Error("index write denied");
      }
      return create(...args);
    });
    await withObjectPrototypeProperties({ code: "EEXIST" }, async () => {
      await expect(initMemory(root, { fs })).rejects.toThrow("index write denied");
    });
    await expect(statFusePath(fs, `${root}/INDEX.md`)).rejects.toMatchObject({
      code: "ENOENT"
    });
  });
  it("does not treat inherited not-found codes as missing path stats", async () => {
    const root = "/repo/.poe-code/memory";
    await seedFs({ [root + "/.keep"]: "" });
    const lookup = fs.lookup;
    vi.spyOn(fs, "lookup").mockImplementation(async (...args) => {
      if (new TextDecoder().decode(args[1]) === "memory") {
        throw new Error("root stat denied");
      }
      return lookup(...args);
    });
    await withObjectPrototypeProperties({ code: "ENOENT" }, async () => {
      await expect(initMemory(root, { fs })).rejects.toThrow("root stat denied");
    });
  });
});
