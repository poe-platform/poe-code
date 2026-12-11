import { describe, expect, it, vi } from "vitest";
import { openGithubNamespaceFuseFileSystem } from "../src/fs/github/index.js";
import { createMemoryFuseFileSystem, createMountFuseFileSystem, readFuseFile, statFusePath } from "../src/core.js";
import { readFuseDirectory } from "../src/runtime-core.js";
import { createNodeFsBridge } from "../src/node/filesystem.js";
import type { FuseFileSystem } from "../src/contracts/fuse.js";

const commit = "a".repeat(40), tree = "b".repeat(40), nested = "c".repeat(40), blob = "d".repeat(40);
const encode = (name: string) => new TextEncoder().encode(name);
function repository() {
  const resolveCommit = vi.fn(async (_request: { owner: string; repo: string; signal: AbortSignal }) => commit);
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    expect(init.method).toBe("GET");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const path = new URL(url).pathname.split("/").slice(4).join("/");
    if (path === `commits/${commit}`) return Response.json({ sha: commit, commit: { tree: { sha: tree } } });
    if (path === `git/trees/${tree}`) return Response.json({ sha: tree, truncated: false, tree: [
      ...["web", "artifacts", "pypkgs", "tests", "docs", "unrelated"].map(path => ({ path, mode: "040000", type: "tree", sha: nested })),
      { path: "AGENTS.md", mode: "100644", type: "blob", sha: blob, size: 5 },
      { path: "link", mode: "120000", type: "blob", sha: blob, size: 5 },
    ] });
    if (path === `git/trees/${nested}`) return Response.json({ sha: nested, truncated: false, tree: [
      { path: "file", mode: "100644", type: "blob", sha: blob, size: 5 },
    ] });
    if (path === `git/blobs/${blob}`) return Response.json({ sha: blob, size: 5, encoding: "base64", content: btoa("hello") });
    throw new Error(`Unexpected request: ${url}`);
  });
  return { fetch, resolveCommit };
}
async function names(fs: FuseFileSystem, path: string) {
  return (await readFuseDirectory(fs, path)).map(entry => new TextDecoder().decode(entry.name));
}

describe("lazy GitHub collection", () => {
  it("does not list owners without a seeded or visited repository pair", async () => {
    const fs = await openGithubNamespaceFuseFileSystem(repository());
    await fs.lookup(fs.root, encode("unvisited"));
    expect(await names(fs, "/")).toEqual([]);
    expect(await names(fs, "/unvisited")).toEqual([]);
    await statFusePath(fs, "/unvisited/repo");
    expect(await names(fs, "/")).toEqual(["unvisited"]);
    await fs.destroy();
  });

  it.each([403, 429])("reports throttling HTTP %s as an error and retries on the next read", async status => {
    const options = repository(), fs = await openGithubNamespaceFuseFileSystem(options);
    await statFusePath(fs, "/owner/repo");
    options.fetch.mockResolvedValueOnce(new Response("private-token", { status, headers: { "Retry-After": "60", "X-RateLimit-Remaining": "0" } }));
    const error = await names(fs, "/owner/repo").catch(error => error);
    expect(error.code).toBe(status === 403 ? "EACCES" : "EIO");
    expect(String(error)).not.toContain("private-token");
    expect(await names(fs, "/owner/repo")).toContain("AGENTS.md");
    await fs.destroy();
  });

  it("never shares repository-scoped blobs merely because their object IDs match", async () => {
    const options = repository();
    const fetch = async (url: string, init: RequestInit) => url.includes("/other/") && url.includes("/blobs/")
      ? Response.json({ sha: blob, size: 5, encoding: "base64", content: btoa("other") }) : options.fetch(url, init);
    const fs = await openGithubNamespaceFuseFileSystem({ ...options, fetch });
    expect(await readFuseFile(fs, "/owner/first/AGENTS.md")).toEqual(encode("hello"));
    expect(await readFuseFile(fs, "/owner/other/AGENTS.md")).toEqual(encode("other"));
    await fs.destroy();
  });

  it("lists only seeds and visited pairs, discovers later repositories, and pins each once", async () => {
    const options = repository();
    const fs = await openGithubNamespaceFuseFileSystem({ ...options, seeds: [{ owner: "seed", repo: "first" }] });
    expect(await names(fs, "/")).toEqual(["seed"]);
    expect(await names(fs, "/seed")).toEqual(["first"]);
    expect(options.fetch).not.toHaveBeenCalled();
    expect(options.resolveCommit).not.toHaveBeenCalled();
    expect(await readFuseFile(fs, "/new/second/web/file")).toEqual(encode("hello"));
    expect(await readFuseFile(fs, "/new/second/AGENTS.md")).toEqual(encode("hello"));
    expect(await readFuseFile(fs, "/new/third/AGENTS.md")).toEqual(encode("hello"));
    expect(await names(fs, "/")).toEqual(["seed", "new"]);
    expect(await names(fs, "/new")).toEqual(["second", "third"]);
    expect(options.resolveCommit.mock.calls.map(([request]) => [request.owner, request.repo])).toEqual([["new", "second"], ["new", "third"]]);
    expect(options.fetch.mock.calls.filter(([url]) => url.includes(`/trees/${nested}`))).toHaveLength(1);
    await fs.destroy();
  });

  it("preserves retained handles and inode identity while new repositories are opened", async () => {
    const fs = await openGithubNamespaceFuseFileSystem(repository());
    const owner = await fs.lookup(fs.root, encode("owner"));
    const repo = await fs.lookup(owner.ino, encode("first"));
    const file = await fs.lookup(repo.ino, encode("AGENTS.md"));
    const fh = await fs.open(file.ino);
    await fs.forget(file.ino, 1);
    await readFuseFile(fs, "/other/second/AGENTS.md");
    const again = await fs.lookup(repo.ino, encode("AGENTS.md"));
    expect(await fs.sameInode!(file.ino, again.ino)).toBe(true);
    expect(await fs.read(file.ino, fh, 0n, 5)).toEqual(encode("hello"));
    const otherOwner = await fs.lookup(fs.root, encode("other"));
    expect(await fs.sameInode!(owner.ino, otherOwner.ino)).toBe(false);
    await fs.release(file.ino, fh);
    await fs.destroy();
  });

  it("coalesces pin resolution and detaches one cancelled reader", async () => {
    const options = repository(), started = Promise.withResolvers<void>(), finish = Promise.withResolvers<string>();
    let signal: AbortSignal;
    options.resolveCommit.mockImplementationOnce(async request => { signal = request.signal; started.resolve(); return finish.promise; });
    const fs = await openGithubNamespaceFuseFileSystem(options);
    const controller = new AbortController();
    const first = readFuseFile(fs, "/owner/repo/AGENTS.md", { signal: controller.signal });
    const second = readFuseFile(fs, "/owner/repo/AGENTS.md");
    await started.promise;
    controller.abort();
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    expect(signal!.aborted).toBe(false);
    finish.resolve(commit);
    expect(await second).toEqual(encode("hello"));
    expect(options.resolveCommit).toHaveBeenCalledOnce();
    expect(options.fetch).toHaveBeenCalledTimes(3);
    await fs.destroy();
  });

  it("cancels the last resolver reader, evicts failure, and never adopts its late result", async () => {
    const options = repository(), started = Promise.withResolvers<void>(), finish = Promise.withResolvers<string>();
    let signal: AbortSignal;
    options.resolveCommit.mockImplementationOnce(async request => { signal = request.signal; started.resolve(); return finish.promise; });
    const fs = await openGithubNamespaceFuseFileSystem(options), controller = new AbortController();
    const first = readFuseFile(fs, "/owner/repo/AGENTS.md", { signal: controller.signal });
    await started.promise;
    controller.abort();
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    expect(signal!.aborted).toBe(true);
    expect(await readFuseFile(fs, "/owner/repo/AGENTS.md")).toEqual(encode("hello"));
    finish.resolve("e".repeat(40));
    await Promise.resolve();
    expect(options.resolveCommit).toHaveBeenCalledTimes(2);
    expect(options.fetch).toHaveBeenCalledTimes(3);
    await fs.destroy();
  });

  it("destroys pending resolution and reads, including noncooperative resolvers", async () => {
    const options = repository(), started = Promise.withResolvers<void>(), finish = Promise.withResolvers<string>();
    let signal: AbortSignal;
    options.resolveCommit.mockImplementationOnce(async request => { signal = request.signal; started.resolve(); return finish.promise; });
    const fs = await openGithubNamespaceFuseFileSystem(options);
    const pending = readFuseFile(fs, "/owner/repo/AGENTS.md");
    const failed = expect(pending).rejects.toMatchObject({ code: "EBADF" });
    await started.promise;
    const destroying = fs.destroy();
    expect(fs.destroy()).toBe(destroying);
    await Promise.all([destroying, failed]);
    expect(signal!.aborted).toBe(true);
    finish.resolve(commit);
    expect(options.fetch).not.toHaveBeenCalled();
    await expect(fs.getattr(fs.root)).rejects.toMatchObject({ code: "EBADF" });
  });

  it("keeps all source by default and applies only explicit repo-aware exclusions", async () => {
    const options = repository();
    const fs = await openGithubNamespaceFuseFileSystem({ ...options, exclude: ({ repo, path }) => repo === "private" && path === "/web" });
    expect(await names(fs, "/owner/public")).toEqual(["web", "artifacts", "pypkgs", "tests", "docs", "unrelated", "AGENTS.md", "link"]);
    expect(await names(fs, "/owner/private")).not.toContain("web");
    await expect(readFuseFile(fs, "/owner/private/web/file")).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFuseFile(fs, "/owner/public/web/file")).toEqual(encode("hello"));
    await fs.destroy();
  });

  it("refuses every mutation, also through a writable outer mount", async () => {
    const options = repository();
    const fs = await openGithubNamespaceFuseFileSystem(options);
    for (const name of ["create", "createAnonymous", "mkdir", "unlink", "rmdir", "removeTree", "removeRecursive", "rename", "checkLink", "link", "symlink", "publish", "publishBatch", "publishSymlink", "trashPut", "trashRestore", "prepareTreeCleanup", "write", "append", "setattr"]) {
      const method = Reflect.get(fs, name) as (...args: unknown[]) => Promise<unknown>;
      await expect(method(fs.root)).rejects.toMatchObject({ code: "EROFS" });
    }
    await expect(fs.open(fs.root, { access: "write" })).rejects.toMatchObject({ code: "EROFS" });
    await expect(fs.access(fs.root, 2)).rejects.toMatchObject({ code: "EROFS" });
    expect(options.fetch).not.toHaveBeenCalled();
    const scratch = createMemoryFuseFileSystem();
    const mounted = createMountFuseFileSystem([{ path: "/", core: scratch, readOnly: false }, { path: "/source", core: fs, readOnly: false }]);
    const node = createNodeFsBridge(mounted);
    try {
      await node.writeFile("/result", "scratch");
      expect(await node.readFile("/source/owner/repo/AGENTS.md", "utf8")).toBe("hello");
      await expect(node.writeFile("/source/owner/repo/AGENTS.md", "changed")).rejects.toMatchObject({ code: "EROFS" });
      await expect(node.mkdir("/source/new")).rejects.toMatchObject({ code: "EROFS" });
    } finally { await mounted.destroy(); await fs.destroy(); await scratch.destroy(); }
  });

  it("rejects cross-repository components and symlinks without reading their blobs", async () => {
    const options = repository(), fs = await openGithubNamespaceFuseFileSystem(options);
    for (const name of ["..", ".", "a/b", "a\\b", "a%2fb", "a?secret", ""]) {
      await expect(fs.lookup(fs.root, encode(name))).rejects.toMatchObject({ code: "EINVAL" });
    }
    await expect(readFuseFile(fs, "/owner/repo/link")).rejects.toMatchObject({ code: "ENOTSUP" });
    expect(options.fetch.mock.calls.some(([url]) => url.includes("/blobs/"))).toBe(false);
    expect(options.resolveCommit).toHaveBeenCalledOnce();
    await fs.destroy();
  });

  it.each(["main", "e".repeat(40)])("rejects invalid or mismatched authoritative pin %s", async pin => {
    const options = repository();
    options.resolveCommit.mockResolvedValue(pin);
    options.fetch.mockResolvedValue(Response.json({ sha: commit, commit: { tree: { sha: tree } } }));
    const fs = await openGithubNamespaceFuseFileSystem(options);
    await expect(statFusePath(fs, "/owner/repo")).rejects.toMatchObject({ code: "EIO" });
    await fs.destroy();
  });

  it("sanitizes resolver errors and retries after failure", async () => {
    const options = repository();
    options.resolveCommit.mockRejectedValueOnce(new Error("private-token"));
    const fs = await openGithubNamespaceFuseFileSystem(options);
    const owner = await fs.lookup(fs.root, encode("owner"));
    const failure = await fs.lookup(owner.ino, encode("repo")).catch(error => error);
    expect(failure.code).toBe("EIO");
    expect(String(failure)).not.toContain("private-token");
    expect(failure.cause).toBeUndefined();
    expect(await readFuseFile(fs, "/owner/repo/AGENTS.md")).toEqual(encode("hello"));
    await fs.destroy();
  });

  it("retains a resolved pin when its commit fetch fails and is retried", async () => {
    const options = repository();
    options.fetch.mockResolvedValueOnce(new Response("limited", { status: 429 }));
    const fs = await openGithubNamespaceFuseFileSystem(options);
    await expect(statFusePath(fs, "/owner/repo")).rejects.toMatchObject({ code: "EIO" });
    expect(await readFuseFile(fs, "/owner/repo/AGENTS.md")).toEqual(encode("hello"));
    expect(options.resolveCommit).toHaveBeenCalledOnce();
    await fs.destroy();
  });

  it("shares request and cache limits across repositories", async () => {
    const options = repository();
    const fs = await openGithubNamespaceFuseFileSystem({ ...options, limits: { maxRequests: 4 } });
    await readFuseFile(fs, "/owner/first/AGENTS.md");
    await expect(readFuseFile(fs, "/owner/second/AGENTS.md")).rejects.toMatchObject({ code: "EFBIG" });
    expect(options.fetch).toHaveBeenCalledTimes(4);
    await fs.destroy();
    const limited = repository();
    const cached = await openGithubNamespaceFuseFileSystem({ ...limited, limits: { maxCacheBytes: 3000 } });
    await readFuseFile(cached, "/owner/first/AGENTS.md");
    await readFuseFile(cached, "/owner/second/AGENTS.md");
    await readFuseFile(cached, "/owner/first/AGENTS.md");
    expect(limited.fetch.mock.calls.filter(([url]) => url.includes("/first/git/trees/"))).toHaveLength(2);
    expect(limited.resolveCommit).toHaveBeenCalledTimes(2);
    await cached.destroy();
  });

  it("bounds total repository discovery, requests, retained inodes, and open handles", async () => {
    const options = repository();
    const fs = await openGithubNamespaceFuseFileSystem({ ...options, limits: { maxRepositories: 1, maxRequests: 3, maxHandles: 1 } });
    expect(await readFuseFile(fs, "/owner/repo/AGENTS.md")).toEqual(encode("hello"));
    await expect(statFusePath(fs, "/owner/another")).rejects.toMatchObject({ code: "ENFILE" });
    await expect(readFuseFile(fs, "/owner/repo/web/file")).rejects.toMatchObject({ code: "EFBIG" });
    const dh = await fs.opendir(fs.root);
    await expect(fs.opendir(fs.root)).rejects.toMatchObject({ code: "EMFILE" });
    await fs.releasedir(fs.root, dh);
    await fs.destroy();
    const tiny = await openGithubNamespaceFuseFileSystem({ ...repository(), limits: { maxInodes: 2 } });
    await tiny.lookup(tiny.root, encode("owner"));
    await expect(tiny.lookup(tiny.root, encode("another"))).rejects.toMatchObject({ code: "ENFILE" });
    await tiny.destroy();
  });

  it.each([
    { seeds: [{ owner: "first", repo: "repo" }, { owner: "second", repo: "repo" }], path: "/" },
    { seeds: [{ owner: "owner", repo: "first" }, { owner: "owner", repo: "second" }], path: "/owner" },
  ])("bounds virtual directory listings too ($path)", async ({ seeds, path }) => {
    const options = repository();
    const fs = await openGithubNamespaceFuseFileSystem({ ...options, seeds, limits: { maxTreeEntries: 1 } });
    await expect(names(fs, path)).rejects.toMatchObject({ code: "EFBIG" });
    expect(options.fetch).not.toHaveBeenCalled();
    await fs.destroy();
  });

  it("bounds concurrent resolver readers and preserves stable directory cookies", async () => {
    const options = repository(), started = Promise.withResolvers<void>(), finish = Promise.withResolvers<string>();
    options.resolveCommit.mockImplementationOnce(async () => { started.resolve(); return finish.promise; });
    const fs = await openGithubNamespaceFuseFileSystem({ ...options, seeds: [{ owner: "owner", repo: "first" }], limits: { maxPendingReads: 1 } });
    const owner = await fs.lookup(fs.root, encode("owner"));
    const dh = await fs.opendir(owner.ino);
    const page = await fs.readdir(owner.ino, dh, 0n, 1);
    const waiting = fs.lookup(owner.ino, encode("second"));
    await started.promise;
    await expect(fs.lookup(owner.ino, encode("second"))).rejects.toMatchObject({ code: "EBUSY" });
    finish.resolve(commit);
    await waiting;
    const next = await fs.readdir(owner.ino, dh, page.entries[0]!.nextOffset, 1);
    expect(next.entries.map(e => new TextDecoder().decode(e.name))).toEqual(["second"]);
    await fs.destroy();
  });
});
