import {
  writeFuseFile,
  mkdirFusePath,
  removeFusePath,
  symlinkFusePath
} from "@poe-platform/safe-fs/runtime-core";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fs, resetFs, seedFs, readText } from "../testing/filesystem.js";
const { appendLogEntries, reconcile, snapshot } = await import("./reconcile.js");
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
describe("snapshot", () => {
  beforeEach(async () => {
    await resetFs();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  it("hashes only markdown pages under pages/", async () => {
    const root = "/repo/.poe-code/memory";
    const architecture = "# Architecture\n";
    const superintendent = ["---", "description: Loop harness", "---", "# Superintendent"].join(
      "\n"
    );
    await seedFs({
      [`${root}/INDEX.md`]: "# Memory index\n",
      [`${root}/LOG.md`]: "",
      [`${root}/pages/architecture.md`]: architecture,
      [`${root}/pages/packages/superintendent.md`]: superintendent,
      [`${root}/notes.md`]: "# ignored\n"
    });
    await expect(snapshot(root, { fs })).resolves.toEqual({
      pages: {
        "pages/architecture.md": hash(architecture),
        "pages/packages/superintendent.md": hash(superintendent)
      }
    });
  });
});
describe("reconcile", () => {
  beforeEach(async () => {
    await resetFs();
    vi.setSystemTime(new Date("2026-04-19T15:04:05.000Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  it("stamps changed pages, denormalizes sources, rewrites the index, and appends one log line per diff", async () => {
    const root = "/repo/.poe-code/memory";
    const unchanged = ["---", "description: Already there", "---", "# Stable page", ""].join("\n");
    await seedFs({
      [`${root}/INDEX.md`]: "# stale\n",
      [`${root}/LOG.md`]: "- 2026-04-18T10:00:00.000Z  **update** `pages/old.md` — old reason\n",
      [`${root}/pages/architecture.md`]: [
        "---",
        "description: Old overview",
        "sources:",
        "  - docs/old-source.md",
        "---",
        "# Architecture",
        "",
        "Old body"
      ].join("\n"),
      [`${root}/pages/deleted.md`]: "# Delete me\n",
      [`${root}/pages/unchanged.md`]: unchanged
    });
    const before = await snapshot(root, { fs });
    await writeFuseFile(
      fs,
      `${root}/pages/architecture.md`,
      new TextEncoder().encode(
        [
          "---",
          "description: System overview",
          "sources:",
          "  - docs/old-source.md",
          "---",
          "# Architecture",
          "",
          "<!-- memory:extracted source=packages/core/src/router.ts#L10-L12 -->",
          "Routes requests through the central router.",
          "",
          "<!-- memory:inferred confidence=0.7 source=packages/core/src/router.ts#L20 -->",
          "The router keeps handlers isolated.",
          ""
        ].join("\n")
      )
    );
    await mkdirFusePath(fs, `${root}/pages/packages`, { recursive: true });
    await writeFuseFile(
      fs,
      `${root}/pages/packages/superintendent.md`,
      new TextEncoder().encode(
        [
          "---",
          "description: Loop harness",
          "sources:",
          "  - docs/old-source.md",
          "---",
          "# Superintendent",
          "",
          "A short summary.",
          ""
        ].join("\n")
      )
    );
    await removeFusePath(fs, `${root}/pages/deleted.md`);
    await writeFuseFile(fs, `${root}/INDEX.md`, new TextEncoder().encode("# broken by agent\n"));
    await expect(
      reconcile(root, before, "ingest", "captured checkpoint rules", { fs })
    ).resolves.toEqual({
      created: ["pages/packages/superintendent.md"],
      deleted: ["pages/deleted.md"],
      updated: ["pages/architecture.md"]
    });
    await expect(readText(`${root}/pages/architecture.md`)).resolves.toBe(
      [
        "---",
        "description: System overview",
        "last_touched_at: 2026-04-19T15:04:05.000Z",
        "sources:",
        "  - packages/core/src/router.ts#L10-L12",
        "  - packages/core/src/router.ts#L20",
        "---",
        "# Architecture",
        "",
        "<!-- memory:extracted source=packages/core/src/router.ts#L10-L12 -->",
        "Routes requests through the central router.",
        "",
        "<!-- memory:inferred confidence=0.7 source=packages/core/src/router.ts#L20 -->",
        "The router keeps handlers isolated.",
        ""
      ].join("\n")
    );
    await expect(readText(`${root}/pages/packages/superintendent.md`)).resolves.toBe(
      [
        "---",
        "description: Loop harness",
        "last_touched_at: 2026-04-19T15:04:05.000Z",
        "---",
        "# Superintendent",
        "",
        "A short summary.",
        ""
      ].join("\n")
    );
    await expect(readText(`${root}/pages/unchanged.md`)).resolves.toBe(unchanged);
    await expect(readText(`${root}/INDEX.md`)).resolves.toBe(
      [
        "# Memory index",
        "",
        "- [architecture](pages/architecture.md) — System overview",
        "- [packages/superintendent](pages/packages/superintendent.md) — Loop harness",
        "- [unchanged](pages/unchanged.md) — Already there",
        ""
      ].join("\n")
    );
    await expect(readText(`${root}/LOG.md`)).resolves.toBe(
      [
        "- 2026-04-18T10:00:00.000Z  **update** `pages/old.md` — old reason",
        "- 2026-04-19T15:04:05.000Z  **update** `pages/architecture.md` — captured checkpoint rules",
        "- 2026-04-19T15:04:05.000Z  **delete** `pages/deleted.md` — captured checkpoint rules",
        "- 2026-04-19T15:04:05.000Z  **create** `pages/packages/superintendent.md` — captured checkpoint rules",
        ""
      ].join("\n")
    );
  });
  it("heals missing INDEX.md and LOG.md without fabricating a diff", async () => {
    const root = "/repo/.poe-code/memory";
    await seedFs({
      [`${root}/pages/architecture.md`]: [
        "---",
        "description: System overview",
        "---",
        "# A",
        ""
      ].join("\n")
    });
    const before = await snapshot(root, { fs });
    await expect(reconcile(root, before, "lint", "no issues", { fs })).resolves.toEqual({
      created: [],
      deleted: [],
      updated: []
    });
    await expect(readText(`${root}/INDEX.md`)).resolves.toBe(
      ["# Memory index", "", "- [architecture](pages/architecture.md) — System overview", ""].join(
        "\n"
      )
    );
    await expect(readText(`${root}/LOG.md`)).resolves.toBe("");
  });
  it("does not treat inherited read error codes as missing generated files", async () => {
    const root = "/repo/.poe-code/memory";
    await seedFs({
      [`${root}/INDEX.md`]: "# Memory index\n",
      [`${root}/LOG.md`]: "",
      [`${root}/pages/page.md`]: "# Page\n"
    });
    const before = await snapshot(root, { fs });
    const lookup = fs.lookup;
    vi.spyOn(fs, "lookup").mockImplementation(async (...args) => {
      if (new TextDecoder().decode(args[1]) === "INDEX.md") {
        throw new Error("index read denied");
      }
      return lookup(...args);
    });
    await withObjectPrototypeProperties({ code: "ENOENT" }, async () => {
      await expect(reconcile(root, before, "lint", "probe", { fs })).rejects.toThrow(
        "index read denied"
      );
    });
  });
  it("rejects a symlinked generated index before overwriting external content", async () => {
    const root = "/repo/.poe-code/memory";
    await seedFs({
      [`${root}/pages/page.md`]: "# Page\n",
      [`${root}/LOG.md`]: "",
      "/outside/index.md": "external index\n"
    });
    await symlinkFusePath(fs, "/outside/index.md", `${root}/INDEX.md`);
    await expect(reconcile(root, { pages: {} }, "update", "probe", { fs })).rejects.toThrow(
      /symbolic link/i
    );
    await expect(readText("/outside/index.md")).resolves.toBe("external index\n");
  });
  it("rejects a symlinked log before appending external history", async () => {
    const root = "/repo/.poe-code/memory";
    await seedFs({
      [`${root}/INDEX.md`]: "# Memory index\n",
      "/outside/log.md": "external log\n"
    });
    await symlinkFusePath(fs, "/outside/log.md", `${root}/LOG.md`);
    await expect(
      appendLogEntries(
        root,
        { created: ["pages/new.md"], updated: [], deleted: [] },
        "probe",
        undefined,
        { fs }
      )
    ).rejects.toThrow(/symbolic link/i);
    await expect(readText("/outside/log.md")).resolves.toBe("external log\n");
  });
  it("preserves a valid index when generated index persistence fails", async () => {
    const root = "/repo/.poe-code/memory";
    const indexPath = `${root}/INDEX.md`;
    const originalIndex = "# Memory index\n\n- [old](pages/old.md) — Existing entry\n";
    await seedFs({
      [indexPath]: originalIndex,
      [`${root}/LOG.md`]: "",
      [`${root}/pages/architecture.md`]: "# Old memory\n"
    });
    const before = await snapshot(root, { fs });
    await writeFuseFile(
      fs,
      `${root}/pages/architecture.md`,
      new TextEncoder().encode("# New memory\n")
    );
    const create = fs.create!;
    let doomed: import("@poe-platform/safe-fs/contracts").FuseInode | undefined;
    const write = fs.write!;
    vi.spyOn(fs, "create").mockImplementation(async (...args) => {
      if (new TextDecoder().decode(args[1]).startsWith("INDEX.md.")) {
        const entry = await create(...args);
        doomed = entry.ino;
        return entry;
      }
      return create(...args);
    });
    vi.spyOn(fs, "write").mockImplementation(async (...args) => {
      if (args[0] === doomed) {
        await write(args[0], args[1], args[2], new TextEncoder().encode("# Memory"), args[4]);
        throw new Error("index disk full");
      }
      return write(...args);
    });
    await expect(reconcile(root, before, "update", "probe", { fs })).rejects.toThrow(
      "index disk full"
    );
    await expect(readText(indexPath)).resolves.toBe(originalIndex);
  });
  it("preserves audit history when log persistence fails", async () => {
    const root = "/repo/.poe-code/memory";
    const logPath = `${root}/LOG.md`;
    const originalLog = "- prior audit record\n";
    await seedFs({
      [`${root}/INDEX.md`]: "# Memory index\n",
      [logPath]: originalLog
    });
    const create = fs.create!;
    let doomed: import("@poe-platform/safe-fs/contracts").FuseInode | undefined;
    const write = fs.write!;
    vi.spyOn(fs, "create").mockImplementation(async (...args) => {
      if (new TextDecoder().decode(args[1]).startsWith("LOG.md.")) {
        const entry = await create(...args);
        doomed = entry.ino;
        return entry;
      }
      return create(...args);
    });
    vi.spyOn(fs, "write").mockImplementation(async (...args) => {
      if (args[0] === doomed) {
        await write(args[0], args[1], args[2], new TextEncoder().encode("- truncated"), args[4]);
        throw new Error("log disk full");
      }
      return write(...args);
    });
    await expect(
      appendLogEntries(
        root,
        { created: ["pages/new.md"], updated: [], deleted: [] },
        "probe",
        undefined,
        { fs }
      )
    ).rejects.toThrow("log disk full");
    await expect(readText(logPath)).resolves.toBe(originalLog);
  });
  it("restores generated index when audit publication fails", async () => {
    const root = "/repo/.poe-code/memory";
    const originalIndex = "# Memory index\n\n- [page](pages/page.md) — Before\n";
    await seedFs({
      [`${root}/INDEX.md`]: originalIndex,
      [`${root}/LOG.md`]: "",
      [`${root}/pages/page.md`]: [
        "---",
        "description: Before",
        "---",
        "# Page",
        "",
        "old",
        ""
      ].join("\n")
    });
    const before = await snapshot(root, { fs });
    await writeFuseFile(
      fs,
      `${root}/pages/page.md`,
      new TextEncoder().encode(
        ["---", "description: After", "---", "# Page", "", "new", ""].join("\n")
      )
    );
    const create = fs.create!;
    vi.spyOn(fs, "create").mockImplementation(async (...args) => {
      if (new TextDecoder().decode(args[1]).startsWith("LOG.md.")) {
        throw new Error("injected log publication failure");
      }
      return create(...args);
    });
    await expect(reconcile(root, before, "update", "updated page", { fs })).rejects.toThrow(
      "injected log publication failure"
    );
    await expect(readText(`${root}/INDEX.md`)).resolves.toBe(originalIndex);
    await expect(readText(`${root}/LOG.md`)).resolves.toBe("");
  });
});
function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
