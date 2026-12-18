import { afterEach, expect, it, vi } from "vitest";
import { openFuseFile, resolveFusePath } from "@poe-code/safe-fs/core";
import { createMcpFileSystem } from "./index.js";
import { encoder } from "./paths.js";
import { fixture } from "./fixture.js";
import { accessRemoteMcpResources } from "safe-bash-command-mcp";

vi.mock("safe-bash-command-mcp", async importOriginal => {
  const actual = await importOriginal<typeof import("safe-bash-command-mcp")>();
  return { ...actual, accessRemoteMcpResources: vi.fn(actual.accessRemoteMcpResources) };
});
import type { McpfsLimits, ResourceReadResult } from "./catalog.js";

const path = "/a/resources/memo/one/~value";
const uri = "memo://one";
afterEach(() => { vi.restoreAllMocks(); vi.mocked(accessRemoteMcpResources).mockReset(); });

function resource(contents: ResourceReadResult["contents"], limits: McpfsLimits) {
  const f = fixture();
  vi.mocked(accessRemoteMcpResources).mockResolvedValue({ contents });
  const fs = createMcpFileSystem({ servers: [{ name: "a", url: "https://a/mcp" }], limits, fetch: f.fetch });
  return { fs, f };
}

const fixtures: Array<[string, ResourceReadResult["contents"], string]> = [
  ["text", [{ uri, text: "123456789" }], "123456789"],
  ["unicode", [{ uri, text: "é😀\ud800" }], "é😀�"],
  ["base64", [{ uri, blob: "MTIzNDU2Nzg5" }], "123456789"],
  ["padded base64", [{ uri, blob: "YQ==" }], "a"],
  ["one padding byte", [{ uri, blob: "YWI=" }], "ab"],
  ["multipart", [{ uri, text: 'é😀\ud800\n"\\\u0000' }, { uri, blob: "YQ==" }], ""],
  ["empty multipart", [], "[]"]
];

it.each(fixtures)("admits %s before encoding, decoding or serializing", async (_name, contents, output) => {
  const expected = contents.length === 1 ? output : JSON.stringify(contents);
  const size = new TextEncoder().encode(expected).length;
  for (const key of ["maxResourceBytes", "maxOpenBytes"] as const) {
    for (const capacity of [size - 1, size]) {
      const { fs } = resource(contents, { [key]: capacity });
      const entry = await resolveFusePath(fs, path);
      const encode = vi.spyOn(encoder, "encode");
      const decode = vi.spyOn(globalThis, "atob");
      const stringify = vi.spyOn(JSON, "stringify");
      try {
        if (capacity < size) {
          await expect(fs.open(entry.ino)).rejects.toMatchObject({ code: key === "maxResourceBytes" ? "EFBIG" : "ENOSPC" });
          expect(encode).not.toHaveBeenCalled();
          expect(decode).not.toHaveBeenCalled();
          expect(stringify.mock.calls.filter(([value]) => Array.isArray(value) && JSON.stringify(value) === expected)).toHaveLength(0);
        } else {
          const handle = await fs.open(entry.ino);
          expect(new TextDecoder().decode(await fs.read(entry.ino, handle, 0n, size + 1))).toBe(expected);
          await fs.release(entry.ino, handle);
        }
      } finally {
        vi.restoreAllMocks();
        await entry.forget();
        await fs.destroy();
      }
    }
  }
});

it("counts retained snapshots during concurrent uncached opens and returns rejected reservations", async () => {
  const { fs } = resource([{ uri, text: "123456789" }], { maxOpenBytes: 18, maxCacheEntries: 0 });
  const entry = await resolveFusePath(fs, path);
  const original = await fs.open(entry.ino);
  const encode = vi.spyOn(encoder, "encode");
  try {
    const results = await Promise.allSettled([fs.open(entry.ino), fs.open(entry.ino)]);
    expect(results.map(result => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(encode.mock.calls.filter(([text]) => text === "123456789")).toHaveLength(1);
    for (const result of results) {
      if (result.status === "fulfilled") await fs.release(entry.ino, result.value);
      else expect(result.reason).toMatchObject({ code: "ENOSPC" });
    }
    const retry = await fs.open(entry.ino);
    await fs.release(entry.ino, retry);
    expect(new TextDecoder().decode(await fs.read(entry.ino, original, 0n, 9))).toBe("123456789");
    await fs.release(entry.ino, original);
    const full = await Promise.all([fs.open(entry.ino), fs.open(entry.ino)]);
    await Promise.all(full.map(handle => fs.release(entry.ino, handle)));
  } finally { await entry.forget(); await fs.destroy(); }
});

it.each(["maxResourceBytes", "maxOpenBytes"] as const)("rejects authoritative skill sizes before reading at %s", async key => {
  const f = fixture();
  vi.mocked(accessRemoteMcpResources).mockResolvedValue({ contents: [{ uri: "skill://demo/SKILL.md", text: f.skill }] });
  const fs = createMcpFileSystem({ servers: [{ name: "a", url: "https://a/mcp" }], fetch: f.fetch, limits: { [key]: 8 } });
  try {
    await expect(openFuseFile(fs, "/a/skills/demo/SKILL.md", { flag: "r" })).rejects.toMatchObject({ code: key === "maxResourceBytes" ? "EFBIG" : "ENOSPC" });
    expect(accessRemoteMcpResources).not.toHaveBeenCalled();
  } finally { await fs.destroy(); }
});

it("reserves known sizes while reads are pending and returns them on cancellation", async () => {
  const f = fixture(), controller = new AbortController();
  const size = new TextEncoder().encode(f.skill).length;
  const fs = createMcpFileSystem({ servers: [{ name: "a", url: "https://a/mcp" }], fetch: f.fetch,
    limits: { maxOpenBytes: size, maxCacheEntries: 0 } });
  const entry = await resolveFusePath(fs, "/a/skills/demo/SKILL.md");
  let started!: () => void;
  const reading = new Promise<void>(resolve => { started = resolve; });
  vi.mocked(accessRemoteMcpResources).mockImplementationOnce(async (_server, _read, options) => {
    started();
    return new Promise<never>((_, reject) => options!.signal!.addEventListener("abort", () => reject(options!.signal!.reason), { once: true }));
  });
  try {
    const canceled = fs.open(entry.ino, { signal: controller.signal });
    const reason = new Error("cancel pending resource");
    const failure = expect(canceled).rejects.toBe(reason);
    await reading;
    await expect(fs.open(entry.ino)).rejects.toMatchObject({ code: "ENOSPC" });
    expect(accessRemoteMcpResources).toHaveBeenCalledTimes(1);
    controller.abort(reason);
    // The rejection keeps the caller's cancellation reason.
    await failure;
    vi.mocked(accessRemoteMcpResources).mockResolvedValue({ contents: [{ uri: "skill://demo/SKILL.md", text: f.skill }] });
    const retry = await fs.open(entry.ino);
    await fs.release(entry.ino, retry);
  } finally { controller.abort(); await entry.forget(); await fs.destroy(); }
});

it.each(["cancel", "decode", "handles"])("returns staged reservations after %s failure", async failure => {
  const { fs } = resource([{ uri, text: "123456789" }], { maxOpenBytes: 18, maxOpenFiles: 1, maxCacheEntries: 0 });
  const entry = await resolveFusePath(fs, path), controller = new AbortController();
  const reason = new Error("canceled snapshot");
  try {
    if (failure === "handles") {
      const opened = await Promise.allSettled([fs.open(entry.ino), fs.open(entry.ino)]);
      expect(opened.map(result => result.status).sort()).toEqual(["fulfilled", "rejected"]);
      for (const result of opened) {
        if (result.status === "fulfilled") await fs.release(entry.ino, result.value);
        else expect(result.reason).toMatchObject({ code: "EMFILE" });
      }
    } else {
      const encode = encoder.encode.bind(encoder);
      vi.spyOn(encoder, "encode").mockImplementationOnce(text => {
        if (failure === "decode") throw reason;
        controller.abort(reason);
        return encode(text);
      });
      await expect(fs.open(entry.ino, { signal: controller.signal })).rejects.toBe(reason);
      vi.restoreAllMocks();
    }
    vi.mocked(accessRemoteMcpResources).mockResolvedValue({ contents: [{ uri, text: "123456789012345678" }] });
    const retry = await fs.open(entry.ino);
    expect(await fs.seekEnd!(entry.ino, retry)).toBe(18n);
    await fs.release(entry.ino, retry);
  } finally { await entry.forget(); await fs.destroy(); }
});

it("returns reservations after manifest rejection and accounts cached handles", async () => {
  const f = fixture();
  const size = new TextEncoder().encode(f.skill).length;
  const fs = createMcpFileSystem({ servers: [{ name: "a", url: "https://a/mcp" }], fetch: f.fetch, limits: { maxOpenBytes: size } });
  const entry = await resolveFusePath(fs, "/a/skills/demo/SKILL.md");
  try {
    vi.mocked(accessRemoteMcpResources).mockResolvedValue({ contents: [{ uri: "skill://demo/SKILL.md", text: "x".repeat(size) }] });
    await expect(fs.open(entry.ino)).rejects.toMatchObject({ code: "EIO" });
    vi.mocked(accessRemoteMcpResources).mockResolvedValue({ contents: [{ uri: "skill://demo/SKILL.md", text: f.skill }] });
    const retry = await fs.open(entry.ino);
    const calls = vi.mocked(accessRemoteMcpResources).mock.calls.length;
    await expect(fs.open(entry.ino)).rejects.toMatchObject({ code: "ENOSPC" });
    await fs.release(entry.ino, retry);
    const cached = await fs.open(entry.ino);
    expect(accessRemoteMcpResources).toHaveBeenCalledTimes(calls);
    await fs.release(entry.ino, cached);
  } finally { await entry.forget(); await fs.destroy(); }
});

it("keeps zero-byte resources and Infinity opt-ins available", async () => {
  for (const capacity of [0, Infinity]) {
    const { fs } = resource([{ uri, text: capacity === 0 ? "" : "é😀" }], { maxResourceBytes: capacity, maxOpenBytes: capacity });
    try {
      const opened = await openFuseFile(fs, path, { flag: "r" });
      expect(await fs.seekEnd!(opened.ino, opened.fh)).toBe(capacity === 0 ? 0n : 6n);
      await opened.release();
    } finally { await fs.destroy(); }
  }
});
