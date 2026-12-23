import { mkdirFusePath, writeFuseFile, symlinkFusePath } from '@poe-platform/safe-fs/core';
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import { globFileSystem, searchFileSystem } from "./filesystem-search.js";

it("matches portable glob syntax without following symbolic directory entries", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const file of ["/repo/src/a.ts", "/repo/src/b.js", "/repo/src/.hidden.ts", "/repo/src/nested/c.ts", "/outside/nested/secret.ts"]) {
    await mkdirFusePath(fs, file.slice(0, file.lastIndexOf("/")), { recursive: true });
    await writeFuseFile(fs, file, new Uint8Array());
  }
  await symlinkFusePath(fs, "/outside", "/repo/src/link");
  expect(await globFileSystem({ cwd: "/repo", pattern: "src/**/*.{ts,js}" }, fs)).toEqual([
    "/repo/src/.hidden.ts", "/repo/src/a.ts", "/repo/src/b.js", "/repo/src/nested/c.ts"
  ]);
  expect(await globFileSystem({ cwd: "/repo", pattern: "src/@(a|b).*" }, fs)).toEqual(["/repo/src/a.ts", "/repo/src/b.js"]);
  expect(await globFileSystem({ cwd: "/repo", pattern: "/repo/src/a.ts" }, fs)).toEqual(["/repo/src/a.ts"]);
  expect(await globFileSystem({ cwd: "/repo", pattern: "missing/**/*.ts" }, fs)).toEqual([]);
  expect(await globFileSystem({ cwd: "/repo", pattern: "src/link/nested/*.ts" }, fs)).toEqual([]);
});


it("searches directly through native filesystem authority", async () => {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/repo");
  await writeFuseFile(memory, "/repo/match.txt", new TextEncoder().encode("needle\nother\nneedle\n"));
  const fs = memory;
  const options = { pattern: "needle", path: "/repo", outputMode: "content" as const, lineNumbers: true, ignoreCase: false, signal: new AbortController().signal };
  expect(await searchFileSystem(options, fs)).toBe("./match.txt:1:needle\n./match.txt:3:needle");
  expect(await searchFileSystem({ ...options, outputMode: "count" }, fs)).toBe("2");
  expect(await searchFileSystem({ ...options, pattern: "absent" }, fs)).toBe("(no matches)");
});

vi.mock("@poe-platform/safe-bash/search", () => {
  throw new Error("Poe Agent must not load the full Safe Bash runtime for grep");
});

it("searches virtual files without loading Safe Bash", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/a.txt", new TextEncoder().encode("héllo needle\nother\nneedle\n"));
    const options = { pattern: "needle", path: "/work", lineNumbers: true, ignoreCase: false, signal: new AbortController().signal };
    expect(await searchFileSystem({ ...options, outputMode: "content" }, fs)).toBe("./a.txt:1:héllo needle\n./a.txt:3:needle");
    expect(await searchFileSystem({ ...options, outputMode: "count" }, fs)).toBe("2");
    expect(await searchFileSystem({ ...options, pattern: "missing", outputMode: "count" }, fs)).toBe("0");
    expect(await searchFileSystem({ ...options, outputMode: "files_with_matches" }, fs)).toBe("./a.txt");
    await expect(searchFileSystem({ ...options, pattern: "[", outputMode: "content" }, fs)).rejects.toThrow("grep failed");
    await expect(searchFileSystem({ ...options, outputMode: "content", signal: AbortSignal.abort(new Error("cancel search")) }, fs)).rejects.toThrow("cancel search");
  } finally { await fs.destroy(); }
});
