import { statFusePath, symlinkFusePath, mkdirFusePath } from "@poe-platform/safe-fs/runtime-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fs, resetFs, seedFs, readText, directoryNames } from "../testing/filesystem.js";
const { appendToPage, clearMemory, writePage } = await import("./write.js");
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
describe("clearMemory", () => {
  beforeEach(async () => {
    await resetFs();
    vi.clearAllMocks();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  it("wipes pages and cache content, then regenerates empty index and log files", async () => {
    await seedFs({
      "/repo/.poe-code/memory/INDEX.md": "# Existing index\n",
      "/repo/.poe-code/memory/LOG.md": "- old entry\n",
      "/repo/.poe-code/memory/pages/architecture.md": "# Architecture\n",
      "/repo/.poe-code/memory/pages/packages/superintendent.md": "# Superintendent\n",
      "/repo/.poe-code/memory/.cache/ingest/source.json": '{"cached":true}\n',
      "/repo/.poe-code/memory/notes.md": "# stray\n"
    });
    await clearMemory("/repo/.poe-code/memory", { fs });
    await expect(directoryNames("/repo/.poe-code/memory/pages")).resolves.toEqual([]);
    await expect(statFusePath(fs, "/repo/.poe-code/memory/.cache")).rejects.toMatchObject({
      code: "ENOENT"
    });
    await expect(readText("/repo/.poe-code/memory/INDEX.md")).resolves.toBe("# Memory index\n");
    await expect(readText("/repo/.poe-code/memory/LOG.md")).resolves.toBe("");
    await expect(statFusePath(fs, "/repo/.poe-code/memory/notes.md")).rejects.toMatchObject({
      code: "ENOENT"
    });
  });
  it("rejects a symlinked memory root without deleting external content", async () => {
    await seedFs({
      "/repo/.poe-code/.keep": "",
      "/outside/pages/remove.md": "preserve me\n",
      "/outside/INDEX.md": "# external index\n",
      "/outside/LOG.md": "external log\n"
    });
    await symlinkFusePath(fs, "/outside", "/repo/.poe-code/memory");
    await expect(clearMemory("/repo/.poe-code/memory", { fs })).rejects.toThrow(/symbolic link/i);
    await expect(readText("/outside/pages/remove.md")).resolves.toBe("preserve me\n");
    await expect(readText("/outside/INDEX.md")).resolves.toBe("# external index\n");
  });
  it("preserves existing memory when replacement scaffold initialization fails", async () => {
    const root = "/repo/.poe-code/memory";
    await seedFs({
      [`${root}/INDEX.md`]: "# Existing index\n",
      [`${root}/LOG.md`]: "- existing audit\n",
      [`${root}/pages/page.md`]: "# Existing page\n"
    });
    const create = fs.create!;
    vi.spyOn(fs, "create").mockImplementation(async (...args) => {
      if (new TextDecoder().decode(args[1]).startsWith("INDEX.md")) {
        throw new Error("injected index recreate failure");
      }
      return create(...args);
    });
    await expect(clearMemory(root, { fs })).rejects.toThrow("injected index recreate failure");
    await expect(readText(`${root}/pages/page.md`)).resolves.toBe("# Existing page\n");
    await expect(readText(`${root}/LOG.md`)).resolves.toBe("- existing audit\n");
    await expect(readText(`${root}/INDEX.md`)).resolves.toBe("# Existing index\n");
  });
  it("clears memory without traversing a symlinked child directory", async () => {
    const root = "/repo/.poe-code/memory";
    await seedFs({
      [`${root}/INDEX.md`]: "# Existing index\n",
      [`${root}/LOG.md`]: "- existing audit\n",
      "/outside/secret.md": "preserve outside\n"
    });
    await mkdirFusePath(fs, `${root}/pages`, { recursive: true });
    await symlinkFusePath(fs, "/outside", `${root}/pages/linked`);
    await expect(clearMemory(root, { fs })).resolves.toBeUndefined();
    await expect(readText("/outside/secret.md")).resolves.toBe("preserve outside\n");
    await expect(directoryNames(`${root}/pages`)).resolves.toEqual([]);
  });
});
describe("writePage", () => {
  beforeEach(async () => {
    await resetFs();
    vi.clearAllMocks();
    vi.setSystemTime(new Date("2026-04-19T16:12:13.000Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  it("writes a page, then reconciles index, log, and frontmatter", async () => {
    const root = "/repo/.poe-code/memory";
    await seedFs({
      [`${root}/INDEX.md`]: "# stale index\n",
      [`${root}/LOG.md`]:
        "- 2026-04-18T10:00:00.000Z  **update** `pages/architecture.md` — old reason\n",
      [`${root}/pages/architecture.md`]: [
        "---",
        "description: System overview",
        "---",
        "# Architecture",
        ""
      ].join("\n")
    });
    await expect(
      writePage(
        root,
        "pages/packages/superintendent.md",
        ["# Superintendent", "", "Checkpoint rules live here.", ""].join("\n"),
        {
          frontmatter: {
            name: "superintendent",
            description: "Loop harness"
          },
          reason: "captured checkpoint rules"
        },
        { fs }
      )
    ).resolves.toEqual({
      created: ["pages/packages/superintendent.md"],
      deleted: [],
      updated: []
    });
    await expect(readText(`${root}/pages/packages/superintendent.md`)).resolves.toBe(
      [
        "---",
        "name: superintendent",
        "description: Loop harness",
        "last_touched_at: 2026-04-19T16:12:13.000Z",
        "---",
        "# Superintendent",
        "",
        "Checkpoint rules live here.",
        ""
      ].join("\n")
    );
    await expect(readText(`${root}/INDEX.md`)).resolves.toBe(
      [
        "# Memory index",
        "",
        "- [architecture](pages/architecture.md) — System overview",
        "- [packages/superintendent](pages/packages/superintendent.md) — Loop harness",
        ""
      ].join("\n")
    );
    await expect(readText(`${root}/LOG.md`)).resolves.toBe(
      [
        "- 2026-04-18T10:00:00.000Z  **update** `pages/architecture.md` — old reason",
        "- 2026-04-19T16:12:13.000Z  **create** `pages/packages/superintendent.md` — captured checkpoint rules",
        ""
      ].join("\n")
    );
  });
  it("removes a newly written page when index publication fails", async () => {
    const root = "/repo/.poe-code/memory";
    await seedFs({
      [`${root}/INDEX.md`]: "# Memory index\n",
      [`${root}/LOG.md`]: ""
    });
    const create = fs.create!;
    vi.spyOn(fs, "create").mockImplementation(async (...args) => {
      if (new TextDecoder().decode(args[1]).startsWith("INDEX.md.")) {
        throw new Error("index offline");
      }
      return create(...args);
    });
    await expect(
      writePage(root, "pages/new.md", "# New memory\n", { reason: "write" }, { fs })
    ).rejects.toThrow("index offline");
    await expect(statFusePath(fs, `${root}/pages/new.md`)).rejects.toMatchObject({
      code: "ENOENT"
    });
    await expect(readText(`${root}/INDEX.md`)).resolves.toBe("# Memory index\n");
  });
  it("rejects writes through symlinked page directories", async () => {
    const root = "/repo/.poe-code/memory";
    await seedFs({
      [`${root}/INDEX.md`]: "# Memory index\n",
      [`${root}/LOG.md`]: "",
      "/outside/.keep": ""
    });
    await mkdirFusePath(fs, `${root}/pages`, { recursive: true });
    await symlinkFusePath(fs, "/outside", `${root}/pages/linked`);
    await expect(
      writePage(root, "pages/linked/new.md", "# New outside\n", { reason: "write" }, { fs })
    ).rejects.toThrow(/symbolic link/i);
    await expect(statFusePath(fs, "/outside/new.md")).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("does not treat inherited not-found codes as a missing original page", async () => {
    const root = "/repo/.poe-code/memory";
    await seedFs({
      [`${root}/INDEX.md`]: "# Memory index\n",
      [`${root}/LOG.md`]: ""
    });
    let deniedInitialRead = false;
    const lookup = fs.lookup;
    vi.spyOn(fs, "lookup").mockImplementation(async (...args) => {
      if (new TextDecoder().decode(args[1]) === "new.md") {
        deniedInitialRead = true;
        throw new Error("page read denied");
      }
      return lookup(...args);
    });
    await withObjectPrototypeProperties({ code: "ENOENT" }, async () => {
      await expect(
        writePage(root, "pages/new.md", "# New memory\n", { reason: "write" }, { fs })
      ).rejects.toThrow("page read denied");
    });
    expect(deniedInitialRead).toBe(true);
  });
});
describe("appendToPage", () => {
  beforeEach(async () => {
    await resetFs();
    vi.clearAllMocks();
    vi.setSystemTime(new Date("2026-04-19T16:12:13.000Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  it("appends to pages with malformed frontmatter using the same tolerant body as readPage", async () => {
    const root = "/repo/.poe-code/memory";
    const original = ["---", "description: [broken", "---", "# Broken", "", "body", ""].join("\n");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await seedFs({
      [`${root}/INDEX.md`]: "# Memory index\n",
      [`${root}/LOG.md`]: "",
      [`${root}/pages/broken.md`]: original
    });
    await expect(
      appendToPage(root, "pages/broken.md", "\nappend\n", { reason: "append" }, { fs })
    ).resolves.toEqual({ created: [], updated: ["pages/broken.md"], deleted: [] });
    await expect(readText(`${root}/pages/broken.md`)).resolves.toContain(`${original}\nappend\n`);
  });
});
describe("appendToPage", () => {
  beforeEach(async () => {
    await resetFs();
    vi.clearAllMocks();
    vi.setSystemTime(new Date("2026-04-19T17:18:19.000Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  it("preserves frontmatter, appends only to the body, and logs an update", async () => {
    const root = "/repo/.poe-code/memory";
    await seedFs({
      [`${root}/INDEX.md`]: "# stale index\n",
      [`${root}/LOG.md`]: "",
      [`${root}/pages/architecture.md`]: [
        "---",
        "name: architecture",
        "description: System overview",
        "---",
        "# Architecture",
        "",
        "Existing detail.",
        ""
      ].join("\n")
    });
    await expect(
      appendToPage(
        root,
        "pages/architecture.md",
        "\nNew detail.\n",
        {
          reason: "captured follow-up"
        },
        { fs }
      )
    ).resolves.toEqual({
      created: [],
      deleted: [],
      updated: ["pages/architecture.md"]
    });
    await expect(readText(`${root}/pages/architecture.md`)).resolves.toBe(
      [
        "---",
        "name: architecture",
        "description: System overview",
        "last_touched_at: 2026-04-19T17:18:19.000Z",
        "---",
        "# Architecture",
        "",
        "Existing detail.",
        "",
        "New detail.",
        ""
      ].join("\n")
    );
    await expect(readText(`${root}/LOG.md`)).resolves.toBe(
      [
        "- 2026-04-19T17:18:19.000Z  **update** `pages/architecture.md` — captured follow-up",
        ""
      ].join("\n")
    );
  });
  it("rejects appends through symlinked page directories", async () => {
    const root = "/repo/.poe-code/memory";
    await seedFs({
      [`${root}/INDEX.md`]: "# Memory index\n",
      [`${root}/LOG.md`]: "",
      "/outside/existing.md": "# Outside\n"
    });
    await mkdirFusePath(fs, `${root}/pages`, { recursive: true });
    await symlinkFusePath(fs, "/outside", `${root}/pages/linked`);
    await expect(
      appendToPage(
        root,
        "pages/linked/existing.md",
        "appended outside\n",
        { reason: "append" },
        { fs }
      )
    ).rejects.toThrow(/symbolic link/i);
    await expect(readText("/outside/existing.md")).resolves.toBe("# Outside\n");
  });
  it("preserves existing authored content when append persistence fails", async () => {
    const root = "/repo/.poe-code/memory";
    const pagePath = `${root}/pages/architecture.md`;
    const originalContent = "---\nname: architecture\n---\n# Existing memory\n";
    await seedFs({
      [pagePath]: originalContent,
      [`${root}/INDEX.md`]: "# Memory index\n",
      [`${root}/LOG.md`]: ""
    });
    const create = fs.create!;
    let doomed: import("@poe-platform/safe-fs/contracts").FuseInode | undefined;
    const write = fs.write!;
    vi.spyOn(fs, "create").mockImplementation(async (...args) => {
      if (new TextDecoder().decode(args[1]).startsWith("architecture.md.")) {
        const entry = await create(...args);
        doomed = entry.ino;
        return entry;
      }
      return create(...args);
    });
    vi.spyOn(fs, "write").mockImplementation(async (...args) => {
      if (args[0] === doomed) {
        await write(args[0], args[1], args[2], new TextEncoder().encode("---\nname:"), args[4]);
        throw new Error("page disk full");
      }
      return write(...args);
    });
    await expect(
      appendToPage(root, "pages/architecture.md", "\nNew detail.\n", { reason: "probe" }, { fs })
    ).rejects.toThrow("page disk full");
    await expect(readText(pagePath)).resolves.toBe(originalContent);
  });
});
