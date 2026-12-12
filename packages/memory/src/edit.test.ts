import { writeFuseFile, symlinkFusePath } from "@poe-platform/safe-fs/runtime-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fs, resetFs, seedFs, readText, directoryNames } from "../testing/filesystem.js";
const { editPage } = await import("./edit.js");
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
describe("editPage", () => {
  beforeEach(async () => {
    await resetFs();
    vi.restoreAllMocks();
  });
  it("writes editor output back through writePage when the content changed", async () => {
    const root = "/repo/.poe-code/memory";
    await seedFs({
      [`${root}/INDEX.md`]: "# Memory index\n",
      [`${root}/LOG.md`]: "",
      [`${root}/pages/architecture.md`]: [
        "---",
        "name: architecture",
        "description: System overview",
        "---",
        "# Architecture",
        "",
        "Original body.",
        ""
      ].join("\n")
    });
    const launchEditor = vi.fn(async (filePath: string) => {
      await writeFuseFile(
        fs,
        filePath,
        new TextEncoder().encode(
          [
            "---",
            "name: architecture",
            "description: Updated overview",
            "---",
            "# Architecture",
            "",
            "Updated body.",
            ""
          ].join("\n")
        )
      );
    });
    await expect(
      editPage(
        root,
        "pages/architecture.md",
        {
          reason: "refined architecture notes",
          launchEditor
        },
        { fs }
      )
    ).resolves.toEqual({
      changed: true,
      diff: {
        created: [],
        deleted: [],
        updated: ["pages/architecture.md"]
      }
    });
    expect(launchEditor).toHaveBeenCalledTimes(1);
    await expect(readText(`${root}/pages/architecture.md`)).resolves.toContain(
      "description: Updated overview"
    );
    await expect(readText(`${root}/pages/architecture.md`)).resolves.toContain("Updated body.");
    await expect(readText(`${root}/LOG.md`)).resolves.toContain("refined architecture notes");
  });
  it("returns unchanged without writing when the editor makes no modifications", async () => {
    const root = "/repo/.poe-code/memory";
    const markdown = "# Existing\n";
    await seedFs({
      [`${root}/INDEX.md`]: "# Memory index\n",
      [`${root}/LOG.md`]: "",
      [`${root}/pages/notes.md`]: markdown
    });
    const launchEditor = vi.fn(async () => {});
    await expect(
      editPage(
        root,
        "pages/notes.md",
        {
          reason: "no-op edit",
          launchEditor
        },
        { fs }
      )
    ).resolves.toEqual({
      changed: false,
      diff: undefined
    });
    expect(launchEditor).toHaveBeenCalledTimes(1);
    await expect(readText(`${root}/pages/notes.md`)).resolves.toBe(markdown);
    await expect(readText(`${root}/LOG.md`)).resolves.toBe("");
  });
  it("creates a new page when editing a missing file under pages/", async () => {
    const root = "/repo/.poe-code/memory";
    await seedFs({
      [`${root}/INDEX.md`]: "# Memory index\n",
      [`${root}/LOG.md`]: ""
    });
    const launchEditor = vi.fn(async (filePath: string) => {
      await writeFuseFile(fs, filePath, new TextEncoder().encode("# New page\n"));
    });
    await expect(
      editPage(
        root,
        "pages/packages/new-feature.md",
        {
          reason: "captured feature notes",
          launchEditor
        },
        { fs }
      )
    ).resolves.toEqual({
      changed: true,
      diff: {
        created: ["pages/packages/new-feature.md"],
        deleted: [],
        updated: []
      }
    });
    await expect(readText(`${root}/pages/packages/new-feature.md`)).resolves.toContain(
      "# New page"
    );
  });
  it("does not open the editor for read errors with inherited missing codes", async () => {
    const root = "/repo/.poe-code/memory";
    await seedFs({
      [`${root}/INDEX.md`]: "# Memory index\n",
      [`${root}/LOG.md`]: ""
    });
    const lookup = fs.lookup;
    vi.spyOn(fs, "lookup").mockImplementation(async (...args) => {
      if (new TextDecoder().decode(args[1]) === "new-feature.md") {
        throw new Error("editor source read denied");
      }
      return lookup(...args);
    });
    const launchEditor = vi.fn(async () => {});
    await withObjectPrototypeProperties({ code: "ENOENT" }, async () => {
      await expect(
        editPage(
          root,
          "pages/packages/new-feature.md",
          {
            reason: "captured feature notes",
            launchEditor
          },
          { fs }
        )
      ).rejects.toThrow("editor source read denied");
    });
    expect(launchEditor).not.toHaveBeenCalled();
  });
  it("rejects traversal paths before copying source content to the editor", async () => {
    const root = "/repo/.poe-code/memory";
    const launchEditor = vi.fn(async () => {});
    await seedFs({
      [`${root}/pages/.keep`]: "",
      "/repo/.poe-code/secret.md": "outside-memory-secret\n"
    });
    await expect(
      editPage(root, "../secret.md", { reason: "inspect", launchEditor }, { fs })
    ).rejects.toThrow("cannot escape");
    expect(launchEditor).not.toHaveBeenCalled();
  });
  it("rejects a symlinked temporary directory before copying page content", async () => {
    const root = "/repo/.poe-code/memory";
    await seedFs({
      [`${root}/pages/note.md`]: "# Secret page\n",
      "/outside/.keep": ""
    });
    await symlinkFusePath(fs, "/outside", `${root}/.tmp`);
    const launchEditor = vi.fn(async () => {});
    await expect(
      editPage(root, "pages/note.md", { reason: "read", launchEditor }, { fs })
    ).rejects.toThrow(/symbolic link/i);
    expect(launchEditor).not.toHaveBeenCalled();
    await expect(directoryNames("/outside")).resolves.toEqual([".keep"]);
  });
  it("returns a persisted update even when temporary cleanup fails", async () => {
    const root = "/repo/.poe-code/memory";
    await seedFs({
      [`${root}/INDEX.md`]: "# Memory index\n",
      [`${root}/LOG.md`]: "",
      [`${root}/pages/note.md`]: "---\nname: note\n---\nOriginal\n"
    });
    vi.spyOn(fs, "unlink").mockRejectedValue(new Error("temp cleanup denied"));
    await expect(
      editPage(
        root,
        "pages/note.md",
        {
          reason: "update note",
          launchEditor: async (filePath) => {
            await writeFuseFile(
              fs,
              filePath,
              new TextEncoder().encode("---\nname: note\n---\nUpdated\n")
            );
          }
        },
        { fs }
      )
    ).resolves.toMatchObject({ changed: true });
    await expect(readText(`${root}/pages/note.md`)).resolves.toContain("Updated");
  });
});
