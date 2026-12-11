import { statFusePath, readFuseDirectory } from '@poe-code/safe-fs/core';
import { afterEach, expect, it, vi } from "vitest";
import { createWebDavFuseFileSystem } from "../src/fs/webdav/webdav.js";
import * as xml from "../src/fs/webdav/xml.js";
import { multistatus, resource, xmlResponse } from "./migration/fs/webdav/mock.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([
  "<x/>".repeat(1024),
  "<x>".repeat(256) + "</x>".repeat(256),
  "<!--x-->".repeat(1024),
  "<![CDATA[]]>".repeat(1024),
  "<?pi x?>".repeat(1024),
])("bounds non-DAV XML structure independently of response count", async extra => {
  const parser = vi.spyOn(xml, "parseXmlSteps");
  const fs = createWebDavFuseFileSystem({
    baseUrl: "https://example.invalid/dav/", maxEntries: 1, maxXmlBytes: 2 * 1024 * 1024,
    xmlLimits: { maxNodes: 512, maxContentNodes: 512, maxDepth: 256, maxAttributes: 512 },
    fetch: async () => xmlResponse(multistatus(resource("/dav/", true), extra)),
  });
  await expect(statFusePath(fs, "/")).rejects.toMatchObject({ code: "EFBIG" });
  expect(parser).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
    maxNodes: 512, maxContentNodes: 512, maxDepth: 256,
  }));
});

it.each([
  ["cancel", true], ["timeout", true], ["cancel", false], ["timeout", false],
])("honors %s while parsing XML with setImmediate available: %s", async (mode, immediate) => {
  if (!immediate) vi.stubGlobal("setImmediate", undefined);
  const caller = new AbortController();
  const decode = TextDecoder.prototype.decode;
  vi.spyOn(TextDecoder.prototype, "decode").mockImplementation(function (this: TextDecoder, ...args) {
    const result = decode.apply(this, args);
    if (mode === "cancel") setTimeout(() => caller.abort("during parsing"), 0);
    else queueMicrotask(() => vi.advanceTimersByTime(10));
    return result;
  });
  if (mode === "timeout") vi.useFakeTimers();
  try {
    const fs = createWebDavFuseFileSystem({
      baseUrl: "https://example.invalid/dav/", timeoutMs: 10,
      fetch: async () => xmlResponse(multistatus(resource("/dav/", true), "<x/>".repeat(10_000))),
    });
    const result = statFusePath(fs, "/", { signal: caller.signal });
    if (mode === "cancel") await expect(result).rejects.toBe("during parsing");
    else await expect(result).rejects.toMatchObject({ code: "ETIMEDOUT" });
  } finally { vi.useRealTimers(); }
});

it("accepts deeply nested metadata with no default XML structure limits", async () => {
  const fs = createWebDavFuseFileSystem({
    baseUrl: "https://example.invalid/dav/",
    fetch: async () => xmlResponse(multistatus(resource("/dav/", true), "<x>".repeat(300) + "</x>".repeat(300))),
  });
  await expect(statFusePath(fs, "/")).resolves.toMatchObject({ type: "directory" });
});

it("passes unlimited XML text and structure budgets by default", async () => {
  const parser = vi.spyOn(xml, "parseXmlSteps");
  const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.invalid/dav/",
    fetch: async () => xmlResponse(multistatus(resource("/dav/", true))) });
  await statFusePath(fs, "/");
  expect(parser).toHaveBeenCalledWith(expect.any(String), { maxTextLength: Infinity, expectedEncoding: "UTF-8" });
});

it("accepts more than 100000 XML nodes by default", async () => {
  const body = multistatus(resource("/dav/", true), "<x/>".repeat(100_001));
  const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.invalid/dav/",
    fetch: async () => xmlResponse(body) });
  await expect(readFuseDirectory(fs, "/")).resolves.toEqual([]);
});

it("enforces an explicitly configured XML attribute limit", async () => {
  const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.invalid/dav/", xmlLimits: { maxAttributes: 1 },
    fetch: async () => xmlResponse(multistatus(resource("/dav/", true), '<x a="1" b="2"/>')) });
  await expect(statFusePath(fs, "/")).rejects.toMatchObject({ code: "EFBIG" });
});

it("accepts metadata bytes above the former default ceiling", async () => {
  const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.invalid/dav/",
    fetch: async () => xmlResponse(multistatus(resource("/dav/", true), "<x>" + "a".repeat(1024 * 1024) + "</x>")) });
  await expect(statFusePath(fs, "/")).resolves.toMatchObject({ type: "directory" });
});

it.each([true, false])("yields while preserving directory entries with setImmediate available: %s", async immediate => {
  if (!immediate) vi.stubGlobal("setImmediate", undefined);
  const nextTurn = immediate ? vi.spyOn(globalThis, "setImmediate") : undefined;
  const timer = vi.spyOn(globalThis, "setTimeout");
  const names = Array.from({ length: 64 }, (_, index) => `file-${String(index).padStart(2, "0")}.txt`);
  const body = multistatus(resource("/dav/", true), ...names.map(name => resource(`/dav/${name}`)));
  const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.invalid/dav/",
    fetch: async (_url, init) => xmlResponse(new Headers(init?.headers).get("Depth") === "1"
      ? body : multistatus(resource("/dav/", true))) });
  try {
    const entries = await readFuseDirectory(fs, "/");
    expect(entries.map(entry => new TextDecoder().decode(entry.name))).toEqual(names);
    const timerYields = timer.mock.calls.filter(([, delay]) => delay === 0);
    if (immediate) {
      expect(nextTurn!.mock.calls.length).toBeGreaterThan(1);
      expect(timerYields).toHaveLength(0);
    } else {
      expect(timerYields.length).toBeGreaterThan(1);
    }
  } finally { await fs.destroy(); }
});
