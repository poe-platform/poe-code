import { symlinkFusePath } from "@poe-platform/safe-fs/runtime-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fs, resetFs, seedFs } from "../testing/filesystem.js";
const { listMemoryFiles, listPages, readPage } = await import("./pages.js");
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
describe("listPages", () => {
  beforeEach(async () => {
    await resetFs();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  it("sorts markdown pages by relPath and skips non-markdown files", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await seedFs({
      "/repo/.poe-code/memory/pages/zeta.md": "# Zeta\n",
      "/repo/.poe-code/memory/pages/packages/alpha.md": [
        "---",
        "description: Alpha package",
        "---",
        "# Alpha",
        "",
        "Body",
        ""
      ].join("\n"),
      "/repo/.poe-code/memory/pages/notes.txt": "ignore me",
      "/repo/.poe-code/memory/INDEX.md": "# Index\n"
    });
    await expect(listPages("/repo/.poe-code/memory", { fs })).resolves.toEqual([
      {
        relPath: "pages/packages/alpha.md",
        frontmatter: {
          description: "Alpha package"
        },
        body: "# Alpha\n\nBody\n",
        bytes: Buffer.byteLength(
          ["---", "description: Alpha package", "---", "# Alpha", "", "Body", ""].join("\n")
        ),
        mtimeMs: expect.any(Number)
      },
      {
        relPath: "pages/zeta.md",
        frontmatter: {},
        body: "# Zeta\n",
        bytes: Buffer.byteLength("# Zeta\n"),
        mtimeMs: expect.any(Number)
      }
    ]);
  });
  it("does not discover markdown pages through symlinked directories", async () => {
    await seedFs({
      "/repo/.poe-code/memory/pages/local.md": "# Local\n",
      "/outside/secret.md": "# Outside\nsecret text\n"
    });
    await symlinkFusePath(fs, "/outside", "/repo/.poe-code/memory/pages/linked");
    await expect(listPages("/repo/.poe-code/memory", { fs })).resolves.toMatchObject([
      { relPath: "pages/local.md", body: "# Local\n" }
    ]);
  });
  it("rejects a symlinked top-level pages directory", async () => {
    await seedFs({
      "/repo/.poe-code/memory/INDEX.md": "# Index\n",
      "/outside/pages/secret.md": "# Outside\nsecret text\n"
    });
    await symlinkFusePath(fs, "/outside/pages", "/repo/.poe-code/memory/pages");
    await expect(listPages("/repo/.poe-code/memory", { fs })).rejects.toThrow(/symbolic link/i);
  });
  it("does not treat inherited lstat error codes as missing path segments", async () => {
    await seedFs({
      "/repo/.poe-code/memory/pages/local.md": "# Local\n"
    });
    const lookup = fs.lookup;
    vi.spyOn(fs, "lookup").mockImplementation(async (...args) => {
      if (new TextDecoder().decode(args[1]) === "pages") {
        throw new Error("page lstat denied");
      }
      return lookup(...args);
    });
    await withObjectPrototypeProperties({ code: "ENOENT" }, async () => {
      await expect(listPages("/repo/.poe-code/memory", { fs })).rejects.toThrow(
        "page lstat denied"
      );
    });
  });
  it("does not treat inherited readdir error codes as missing page directories", async () => {
    await seedFs({
      "/repo/.poe-code/memory/pages/local.md": "# Local\n"
    });
    vi.spyOn(fs, "readdir").mockRejectedValue(new Error("page scan denied"));
    await withObjectPrototypeProperties({ code: "ENOENT" }, async () => {
      await expect(listPages("/repo/.poe-code/memory", { fs })).rejects.toThrow("page scan denied");
    });
  });
});
describe("listMemoryFiles", () => {
  beforeEach(async () => {
    await resetFs();
  });
  it("lists the memory root INDEX.md and LOG.md alongside pages", async () => {
    await seedFs({
      "/repo/.poe-code/memory/INDEX.md": "# Memory index\n",
      "/repo/.poe-code/memory/LOG.md": "",
      "/repo/.poe-code/memory/pages/one.md": "# One\n"
    });
    await expect(listMemoryFiles("/repo/.poe-code/memory", { fs })).resolves.toMatchObject([
      { relPath: "INDEX.md", body: "# Memory index\n" },
      { relPath: "LOG.md", body: "" },
      { relPath: "pages/one.md", body: "# One\n" }
    ]);
  });
  it("skips ingest cache entries at the memory root", async () => {
    await seedFs({
      "/repo/.poe-code/memory/INDEX.md": "# Memory index\n",
      "/repo/.poe-code/memory/.cache/ingest/entry.md": "# Cached\n"
    });
    await expect(listMemoryFiles("/repo/.poe-code/memory", { fs })).resolves.toMatchObject([
      { relPath: "INDEX.md" }
    ]);
  });
});
describe("readPage", () => {
  beforeEach(async () => {
    await resetFs();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  it("parses frontmatter for a markdown page inside the memory root", async () => {
    const content = [
      "---",
      "name: superintendent",
      "description: Loop harness",
      "---",
      "# Superintendent",
      "",
      "Body",
      ""
    ].join("\n");
    await seedFs({
      "/repo/.poe-code/memory/pages/packages/superintendent.md": content
    });
    await expect(
      readPage("/repo/.poe-code/memory", "pages/packages/superintendent.md", { fs })
    ).resolves.toEqual({
      relPath: "pages/packages/superintendent.md",
      frontmatter: {
        name: "superintendent",
        description: "Loop harness"
      },
      body: "# Superintendent\n\nBody\n",
      bytes: Buffer.byteLength(content),
      mtimeMs: expect.any(Number)
    });
  });
  it("falls back to the raw body and warns when frontmatter is malformed", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const content = ["---", "name: [broken", "---", "# Broken", ""].join("\n");
    await seedFs({
      "/repo/.poe-code/memory/pages/broken.md": content
    });
    await expect(readPage("/repo/.poe-code/memory", "pages/broken.md", { fs })).resolves.toEqual({
      relPath: "pages/broken.md",
      frontmatter: {},
      body: content,
      bytes: Buffer.byteLength(content),
      mtimeMs: expect.any(Number)
    });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Failed to parse frontmatter for "pages/broken.md"')
    );
  });
  it("rejects traversal and non-markdown paths", async () => {
    await expect(readPage("/repo/.poe-code/memory", "../secrets.md", { fs })).rejects.toThrow(
      /escape/i
    );
    await expect(readPage("/repo/.poe-code/memory", "pages/notes.txt", { fs })).rejects.toThrow(
      /markdown/i
    );
  });
  it("rejects reads through symlinked page directories", async () => {
    await seedFs({
      "/repo/.poe-code/memory/pages/.keep": "",
      "/outside/secret.md": "# Outside\nsecret text\n"
    });
    await symlinkFusePath(fs, "/outside", "/repo/.poe-code/memory/pages/linked");
    await expect(
      readPage("/repo/.poe-code/memory", "pages/linked/secret.md", { fs })
    ).rejects.toThrow(/symbolic link/i);
  });
});
