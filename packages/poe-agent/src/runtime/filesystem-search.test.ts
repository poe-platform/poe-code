import { mkdirFusePath, writeFuseFile, symlinkFusePath } from '@poe-code/safe-fs/core';
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { createFsBridge } from "@poe-code/safe-fs/bridge";
import { globFileSystem, searchFileSystem } from "./filesystem-search.js";

it("matches portable glob syntax without following symbolic directory entries", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const file of ["/repo/src/a.ts", "/repo/src/b.js", "/repo/src/.hidden.ts", "/repo/src/nested/c.ts", "/outside/nested/secret.ts"]) {
    await mkdirFusePath(fs, file.slice(0, file.lastIndexOf("/")), { recursive: true });
    await writeFuseFile(fs, file, new Uint8Array());
  }
  await symlinkFusePath(fs, "/outside", "/repo/src/link");
  const bridge = createFsBridge((fs), { cwd: "/repo", root: "/", codec: {
    isEncoding: encoding => encoding === "utf8",
    encode: text => new TextEncoder().encode(text), decode: bytes => new TextDecoder().decode(bytes)
  } });
  expect(await globFileSystem({ cwd: "/repo", pattern: "src/**/*.{ts,js}" }, bridge)).toEqual([
    "/repo/src/.hidden.ts", "/repo/src/a.ts", "/repo/src/b.js", "/repo/src/nested/c.ts"
  ]);
  expect(await globFileSystem({ cwd: "/repo", pattern: "src/@(a|b).*" }, bridge)).toEqual(["/repo/src/a.ts", "/repo/src/b.js"]);
  expect(await globFileSystem({ cwd: "/repo", pattern: "/repo/src/a.ts" }, bridge)).toEqual(["/repo/src/a.ts"]);
  expect(await globFileSystem({ cwd: "/repo", pattern: "missing/**/*.ts" }, bridge)).toEqual([]);
  expect(await globFileSystem({ cwd: "/repo", pattern: "src/link/nested/*.ts" }, bridge)).toEqual([]);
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
