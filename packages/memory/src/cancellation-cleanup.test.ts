import { expect, it, vi } from "vitest";
import { createFs } from "../testing/filesystem.js";
import { readFuseFile, readFuseDirectory, statFusePath } from "@poe-platform/safe-fs/runtime-core";
import { initMemory } from "./init.js";
import { editPage } from "./edit.js";
import { clearMemory, writePage } from "./write.js";
import { clearCache } from "./cache.js";
import type { IngestCacheEntry } from "./types.js";

it("removes incomplete scaffolding after cancellation", async () => {
  const fs = await createFs();
  const controller = new AbortController();
  const failure = new Error("cancel scaffold");
  const create = fs.create!;
  vi.spyOn(fs, "create").mockImplementation(async (...args) => {
    if (new TextDecoder().decode(args[1]) === "LOG.md") {
      controller.abort(failure);
      throw failure;
    }
    return create(...args);
  });
  await expect(initMemory("/repo/memory", { fs, signal: controller.signal })).rejects.toBe(failure);
  await expect(statFusePath(fs, "/repo/memory")).rejects.toMatchObject({ code: "ENOENT" });
});

it("removes editor scratch after cancellation", async () => {
  const fs = await createFs({ "/repo/memory/pages/page.md": "original" });
  const controller = new AbortController();
  const failure = new Error("cancel editor");
  await expect(
    editPage(
      "/repo/memory",
      "pages/page.md",
      {
        reason: "edit",
        launchEditor: async () => {
          controller.abort(failure);
          throw failure;
        }
      },
      { fs, signal: controller.signal }
    )
  ).rejects.toBe(failure);
  expect(await readFuseDirectory(fs, "/repo/memory/.tmp")).toEqual([]);
});

it("restores removed expired entries after cancellation", async () => {
  const entry: IngestCacheEntry = {
    key: "a",
    ingestedAt: "2000-01-01T00:00:00Z",
    sourceLabel: "source",
    diff: { created: [], updated: [], deleted: [] },
    exitCode: 0,
    durationMs: 0,
    memoryTokens: 0,
    sourceTokens: 0,
    promptTemplateVersion: "1",
    agentId: "codex"
  };
  const a = JSON.stringify(entry),
    b = JSON.stringify({ ...entry, key: "b" });
  const directory = "/repo/memory/.cache/ingest";
  const fs = await createFs({ [directory + "/a.json"]: a, [directory + "/b.json"]: b });
  const controller = new AbortController();
  const failure = new Error("cancel cache removal");
  const unlink = fs.unlink!;
  vi.spyOn(fs, "unlink").mockImplementation(async (...args) => {
    if (new TextDecoder().decode(args[1]) === "b.json") {
      controller.abort(failure);
      throw failure;
    }
    return unlink(...args);
  });
  await expect(
    clearCache("/repo/memory", { olderThanMs: 1 }, { fs, signal: controller.signal })
  ).rejects.toBe(failure);
  expect(new TextDecoder().decode(await readFuseFile(fs, directory + "/a.json"))).toBe(a);
  expect(new TextDecoder().decode(await readFuseFile(fs, directory + "/b.json"))).toBe(b);
});

it("restores the original root after a cancelled clear publication", async () => {
  const fs = await createFs({ "/repo/memory/pages/page.md": "original" });
  const controller = new AbortController();
  const failure = new Error("cancel clear");
  const rename = fs.rename!;
  vi.spyOn(fs, "rename").mockImplementation(async (...args) => {
    if (new TextDecoder().decode(args[1]).startsWith("memory.clear-")) {
      controller.abort(failure);
      throw failure;
    }
    return rename(...args);
  });
  await expect(clearMemory("/repo/memory", { fs, signal: controller.signal })).rejects.toBe(
    failure
  );
  expect(new TextDecoder().decode(await readFuseFile(fs, "/repo/memory/pages/page.md"))).toBe(
    "original"
  );
  expect(
    (await readFuseDirectory(fs, "/repo")).map((entry) => new TextDecoder().decode(entry.name))
  ).toEqual(["memory"]);
});

it("restores authored pages and generated metadata after cancelled audit publication", async () => {
  const root = "/repo/memory";
  const originals = {
    [root + "/pages/page.md"]: "original page",
    [root + "/INDEX.md"]: "original index",
    [root + "/LOG.md"]: "original log"
  };
  const fs = await createFs(originals);
  const controller = new AbortController();
  const failure = new Error("cancel audit");
  const create = fs.create!;
  let cancelled = false;
  vi.spyOn(fs, "create").mockImplementation(async (...args) => {
    if (!cancelled && new TextDecoder().decode(args[1]).startsWith("LOG.md.")) {
      cancelled = true;
      controller.abort(failure);
      throw failure;
    }
    return create(...args);
  });
  await expect(
    writePage(
      root,
      "pages/page.md",
      "replacement",
      { reason: "update" },
      { fs, signal: controller.signal }
    )
  ).rejects.toBe(failure);
  for (const [path, content] of Object.entries(originals))
    expect(new TextDecoder().decode(await readFuseFile(fs, path))).toBe(content);
});
