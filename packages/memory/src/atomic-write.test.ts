import { statFusePath } from "@poe-platform/safe-fs/runtime-core";
import { fs, resetFs, seedFs, readText, directoryNames } from "../testing/filesystem.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
const { writeFileAtomically } = await import("./atomic-write.js");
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
describe("writeFileAtomically", () => {
  beforeEach(async () => {
    await resetFs();
    vi.restoreAllMocks();
  });
  it("does not remove a colliding temporary symlink", async () => {
    const filePath = "/repo/.poe-code/memory/pages/page.md";
    const outsidePath = "/outside.tmp";
    await seedFs({
      [filePath]: "# Existing\n",
      [outsidePath]: "outside-state\n"
    });
    let tempPath: string | undefined;
    const create = fs.create!;
    vi.spyOn(fs, "create").mockImplementation(async (...args) => {
      const name = new TextDecoder().decode(args[1]);
      if (tempPath === undefined && name.startsWith("page.md.") && name.endsWith(".tmp")) {
        tempPath = "/repo/.poe-code/memory/pages/" + name;
        await fs.symlink!(args[0], args[1], new TextEncoder().encode(outsidePath));
        expect(args[2].flag).toBe("wx");
      }
      return create(...args);
    });
    await expect(writeFileAtomically(filePath, "# Updated\n", { fs })).rejects.toThrow();
    expect(tempPath).toBeDefined();
    expect(await readText(outsidePath)).toBe("outside-state\n");
    expect(
      (await statFusePath(fs, tempPath as string, { followFinal: false })).type === "symlink"
    ).toBe(true);
    await expect(readText(filePath)).resolves.toBe("# Existing\n");
  });
  it("removes a partial temporary file when the temp write fails", async () => {
    const filePath = "/repo/.poe-code/memory/pages/page.md";
    await seedFs({
      [filePath]: "# Existing\n"
    });
    let tempPath: string | undefined;
    const create = fs.create!;
    let doomed: import("@poe-platform/safe-fs/contracts").FuseInode | undefined;
    vi.spyOn(fs, "create").mockImplementation(async (...args) => {
      const entry = await create(...args);
      tempPath = "/repo/.poe-code/memory/pages/" + new TextDecoder().decode(args[1]);
      doomed = entry.ino;
      return entry;
    });
    const write = fs.write!;
    vi.spyOn(fs, "write").mockImplementation(async (...args) => {
      if (args[0] === doomed) {
        await write(args[0], args[1], args[2], new TextEncoder().encode("partial\n"), args[4]);
        throw new Error("disk full");
      }
      return write(...args);
    });
    await expect(writeFileAtomically(filePath, "# Updated\n", { fs })).rejects.toThrow("disk full");
    expect(tempPath).toBeDefined();
    await expect(readText(tempPath as string)).rejects.toMatchObject({
      code: "ENOENT"
    });
    await expect(readText(filePath)).resolves.toBe("# Existing\n");
  });
  it("removes a partial temporary file when the write error only inherits an existing-path code", async () => {
    const filePath = "/repo/.poe-code/memory/pages/page.md";
    await seedFs({
      [filePath]: "# Existing\n"
    });
    let tempPath: string | undefined;
    vi.spyOn(fs, "create").mockImplementation(async (...args) => {
      tempPath = "/repo/.poe-code/memory/pages/" + new TextDecoder().decode(args[1]);
      throw new Error("temp write denied");
    });
    await withObjectPrototypeProperties({ code: "EEXIST" }, async () => {
      await expect(writeFileAtomically(filePath, "# Updated\n", { fs })).rejects.toThrow(
        "temp write denied"
      );
    });
    expect(tempPath).toBeDefined();
    await expect(readText(tempPath as string)).rejects.toMatchObject({
      code: "ENOENT"
    });
    await expect(readText(filePath)).resolves.toBe("# Existing\n");
  });
});

it("removes an unpublished temporary file after cancellation", async () => {
  await resetFs();
  const filePath = "/repo/page.md";
  await seedFs({ [filePath]: "original" });
  const controller = new AbortController();
  const failure = new Error("cancel publication");
  vi.spyOn(fs, "rename").mockImplementation(async () => {
    controller.abort(failure);
    throw failure;
  });
  await expect(
    writeFileAtomically(filePath, "replacement", { fs, signal: controller.signal })
  ).rejects.toBe(failure);
  expect(await directoryNames("/repo")).toEqual(["page.md"]);
  expect(await readText(filePath)).toBe("original");
});
