import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { openGithubNamespaceFuseFileSystem, type GithubNamespaceOptions } from "../src/fs/github/index.js";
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
    if (path === `git/commits/${commit}`) return Response.json({ sha: commit, tree: { sha: tree } });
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
  it("keeps catalog entry metadata and directory handles local until contents are requested", async () => {
    const options = repository();
    const fs = await openGithubNamespaceFuseFileSystem({ ...options, repositories: [
      { owner: "owner", repo: "first", description: "First" },
      { owner: "owner", repo: "second", description: "Second" },
      { owner: "other", repo: "third", description: "Third" },
    ], exclude: ({ path }) => path === "/private" });
    try {
      const entries = await readFuseDirectory(fs, "/");
      expect(entries).toHaveLength(4);
      for (const entry of entries) {
        const found = await fs.lookup(fs.root, entry.name);
        expect(await fs.getattr(found.ino)).toEqual(found.attr);
        expect(found.attr.type).toBe(entry.type);
        const dh = entry.type === "directory" ? await fs.opendir(found.ino) : undefined;
        await fs.forget(found.ino, 1);
        const again = await fs.lookup(fs.root, entry.name);
        expect(await fs.sameInode!(found.ino, again.ino)).toBe(true);
        if (dh) await fs.releasedir(found.ino, dh);
        await fs.forget(again.ino, 1);
      }
      const dynamic = await fs.lookup(fs.root, encode("later--repo"));
      expect((await fs.getattr(dynamic.ino)).type).toBe("directory");
      const dh = await fs.opendir(dynamic.ino);
      await fs.forget(dynamic.ino, 1);
      await expect(fs.lookup(dynamic.ino, encode("private"))).rejects.toMatchObject({ code: "ENOENT" });
      await expect(fs.mkdir!(dynamic.ino, encode("new"), 0o755)).rejects.toMatchObject({ code: "EROFS" });
      await expect(fs.access(dynamic.ino, 2)).rejects.toMatchObject({ code: "EROFS" });
      expect(options.resolveCommit).not.toHaveBeenCalled();
      expect(options.fetch).not.toHaveBeenCalled();
      expect((await fs.readdir(dynamic.ino, dh, 0n, 100)).entries.map(entry => new TextDecoder().decode(entry.name))).toContain("AGENTS.md");
      expect(options.resolveCommit.mock.calls.map(([{ owner, repo }]) => [owner, repo])).toEqual([["later", "repo"]]);
      expect(options.fetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
        `/repos/later/repo/git/commits/${commit}`, `/repos/later/repo/git/trees/${tree}`,
      ]);
      await fs.releasedir(dynamic.ino, dh);
    } finally { await fs.destroy(); }
  });

  it("generates a local immutable guide from configured descriptions and relative repository links", async () => {
    expectTypeOf<NonNullable<GithubNamespaceOptions["repositories"]>[number]>().toEqualTypeOf<{ owner: string; repo: string; description: string }>();
    const options = repository();
    const repositories = [
      { owner: "example", repo: "app", description: "Application and shared libraries.\n\nStart in `web/`.\n\nKeep café examples intact." },
      { owner: "other", repo: "tools", description: "Command-line tools." },
    ];
    const fs = await openGithubNamespaceFuseFileSystem({ ...options, repositories });
    const guide = encode("# Repositories\n\n## [example/app](./example--app/)\n\nApplication and shared libraries.\n\nStart in `web/`.\n\nKeep café examples intact.\n\n## [other/tools](./other--tools/)\n\nCommand-line tools.\n");
    expect(await names(fs, "/")).toEqual(["AGENTS.md", "example--app", "other--tools"]);
    const dh = await fs.opendir(fs.root);
    const page = await fs.readdir(fs.root, dh, 0n, 1);
    expect(page.entries.map(({ type }) => type)).toEqual(["file"]);
    expect(page.eof).toBe(false);
    const rest = await fs.readdir(fs.root, dh, page.entries[0]!.nextOffset, 2);
    expect(rest.entries.map(({ type }) => type)).toEqual(["directory", "directory"]);
    expect(rest.eof).toBe(true);
    await fs.releasedir(fs.root, dh);
    expect(await statFusePath(fs, "/AGENTS.md")).toMatchObject({ type: "file", size: BigInt(guide.length), mode: 0o444 });
    expect(await readFuseFile(fs, "/AGENTS.md")).toEqual(guide);
    repositories[0]!.description = "Changed after construction";
    expect(await readFuseFile(fs, "/AGENTS.md")).toEqual(guide);
    expect(options.fetch).not.toHaveBeenCalled();
    expect(options.resolveCommit).not.toHaveBeenCalled();
    expect(await readFuseFile(fs, "/example--app/AGENTS.md")).toEqual(encode("hello"));
    expect(await readFuseFile(fs, "/linked--new/AGENTS.md")).toEqual(encode("hello"));
    expect(await readFuseFile(fs, "/AGENTS.md")).toEqual(guide);
    await fs.destroy();
  });

  it("retains positioned guide reads and inode identity across forget and repository discovery", async () => {
    const options = repository(), fs = await openGithubNamespaceFuseFileSystem(options);
    const guide = await fs.lookup(fs.root, encode("AGENTS.md")), fh = await fs.open(guide.ino);
    await fs.forget(guide.ino, 1);
    const bytes = encode("# Repositories\n");
    const read = await fs.read(guide.ino, fh, 2n, 5);
    expect(read).toEqual(bytes.slice(2, 7));
    read.fill(0);
    expect(await fs.read(guide.ino, fh, 0n, 100)).toEqual(bytes);
    expect(await fs.seekEnd!(guide.ino, fh)).toBe(BigInt(bytes.length));
    expect(await fs.read(guide.ino, fh, BigInt(bytes.length), 10)).toEqual(new Uint8Array());
    expect(await fs.read(guide.ino, fh, 0n, 0)).toEqual(new Uint8Array());
    const controller = new AbortController(); controller.abort();
    await expect(fs.read(guide.ino, fh, 0n, 5, { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(options.fetch).not.toHaveBeenCalled();
    expect(options.resolveCommit).not.toHaveBeenCalled();
    await readFuseFile(fs, "/later--repo/AGENTS.md");
    expect(await fs.read(guide.ino, fh, 0n, 100)).toEqual(bytes);
    await fs.release(guide.ino, fh);
    const again = await fs.lookup(fs.root, encode("AGENTS.md"));
    expect(await fs.sameInode!(guide.ino, again.ino)).toBe(true);
    await fs.destroy();
  });

  it("keeps the local guide readonly through a writable mount without resolving repositories", async () => {
    const options = repository(), fs = await openGithubNamespaceFuseFileSystem(options);
    const scratch = createMemoryFuseFileSystem();
    const mounted = createMountFuseFileSystem([{ path: "/", core: scratch, readOnly: false }, { path: "/catalog", core: fs, readOnly: false }]);
    const node = createNodeFsBridge(mounted);
    try {
      expect(await node.readFile("/catalog/AGENTS.md", "utf8")).toBe("# Repositories\n");
      await expect(node.writeFile("/catalog/AGENTS.md", "changed")).rejects.toMatchObject({ code: "EROFS" });
      await expect(node.unlink("/catalog/AGENTS.md")).rejects.toMatchObject({ code: "EROFS" });
      await expect(node.rename("/catalog/AGENTS.md", "/catalog/moved")).rejects.toMatchObject({ code: "EROFS" });
      const guide = await fs.lookup(fs.root, encode("AGENTS.md"));
      for (const name of ["create", "createAnonymous", "mkdir", "unlink", "rmdir", "removeTree", "removeRecursive", "rename", "checkLink", "link", "symlink", "publish", "publishBatch", "publishSymlink", "trashPut", "trashRestore", "prepareTreeCleanup", "write", "append", "setattr"]) {
        const method = Reflect.get(fs, name) as (...args: unknown[]) => Promise<unknown>;
        await expect(method(guide.ino)).rejects.toMatchObject({ code: "EROFS" });
      }
      await expect(fs.open(guide.ino, { access: "write" })).rejects.toMatchObject({ code: "EROFS" });
      await expect(fs.access(guide.ino, 2)).rejects.toMatchObject({ code: "EROFS" });
      expect(options.fetch).not.toHaveBeenCalled();
      expect(options.resolveCommit).not.toHaveBeenCalled();
    } finally { await mounted.destroy(); await fs.destroy(); await scratch.destroy(); }
  });

  it("bounds generated UTF-8 guide bytes and reserves its root name", async () => {
    const options = repository();
    await expect(openGithubNamespaceFuseFileSystem({ ...options, limits: { maxBlobBytes: 1 } })).rejects.toMatchObject({ code: "EFBIG" });
    const repositories = [{ owner: "owner", repo: "repo", description: "é".repeat(100) }];
    await expect(openGithubNamespaceFuseFileSystem({ ...options, repositories, limits: { maxBlobBytes: 200 } })).rejects.toMatchObject({ code: "EFBIG" });
    await expect(openGithubNamespaceFuseFileSystem({ ...options, repositories: [{ owner: "AGENTS.md", repo: "repo", description: "reserved" }] })).rejects.toMatchObject({ code: "EINVAL" });
    const guide = encode("# Repositories\n\n## [owner/repo](./owner--repo/)\n\n" + "é".repeat(100) + "\n");
    const fs = await openGithubNamespaceFuseFileSystem({ ...options, repositories, limits: { maxBlobBytes: guide.length } });
    expect(await readFuseFile(fs, "/AGENTS.md")).toEqual(guide);
    await fs.destroy();
    expect(options.fetch).not.toHaveBeenCalled();
    expect(options.resolveCommit).not.toHaveBeenCalled();
  });

  it("has no owner directories or nested compatibility paths", async () => {
    const options = repository(), fs = await openGithubNamespaceFuseFileSystem(options);
    await expect(fs.lookup(fs.root, encode("unvisited"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(statFusePath(fs, "/unvisited/repo")).rejects.toMatchObject({ code: "ENOENT" });
    expect(await names(fs, "/")).toEqual(["AGENTS.md"]);
    expect(options.fetch).not.toHaveBeenCalled();
    expect(options.resolveCommit).not.toHaveBeenCalled();
    await statFusePath(fs, "/unvisited--repo");
    expect(await names(fs, "/")).toEqual(["AGENTS.md", "unvisited--repo"]);
    await fs.destroy();
  });

  it("splits the first separator and preserves valid owner spelling and repository hyphens", async () => {
    const options = repository();
    const fs = await openGithubNamespaceFuseFileSystem({ ...options, repositories: [
      { owner: "Valid-Owner", repo: "app--tools", description: "Tools" },
      { owner: "Valid-Owner", repo: "-app", description: "Application" },
    ] });
    expect(await names(fs, "/")).toEqual(["AGENTS.md", "Valid-Owner--app--tools", "Valid-Owner---app"]);
    expect(await readFuseFile(fs, "/AGENTS.md")).toEqual(encode("# Repositories\n\n## [Valid-Owner/app--tools](./Valid-Owner--app--tools/)\n\nTools\n\n## [Valid-Owner/-app](./Valid-Owner---app/)\n\nApplication\n"));
    expect(options.fetch).not.toHaveBeenCalled();
    expect(options.resolveCommit).not.toHaveBeenCalled();
    await readFuseFile(fs, "/Valid-Owner--app--tools/AGENTS.md");
    await readFuseFile(fs, "/Valid-Owner---app/AGENTS.md");
    await readFuseFile(fs, "/linked--repo--tools/AGENTS.md");
    expect(options.resolveCommit.mock.calls.map(([{ owner, repo }]) => [owner, repo])).toEqual([
      ["Valid-Owner", "app--tools"], ["Valid-Owner", "-app"], ["linked", "repo--tools"],
    ]);
    await fs.destroy();
  });

  it.each(["bad--owner", "-owner", "owner-", "owner.name", "owner_name", "a".repeat(40), ""])("rejects invalid or ambiguous configured owner %s", async owner => {
    const options = repository();
    await expect(openGithubNamespaceFuseFileSystem({ ...options, repositories: [
      { owner: "bad", repo: "owner--repo", description: "Valid pair" },
      { owner, repo: "repo", description: "Invalid pair" },
    ] })).rejects.toMatchObject({ code: "EINVAL" });
    expect(options.fetch).not.toHaveBeenCalled();
    expect(options.resolveCommit).not.toHaveBeenCalled();
  });

  it.each(["-owner--repo", "owner.name--repo", "owner_name--repo", "--repo", "owner--", "owner--..", "a".repeat(40) + "--repo"])("rejects invalid dynamic repository name %s", async name => {
    const options = repository(), fs = await openGithubNamespaceFuseFileSystem(options);
    await expect(fs.lookup(fs.root, encode(name))).rejects.toMatchObject({ code: "EINVAL" });
    expect(await names(fs, "/")).toEqual(["AGENTS.md"]);
    expect(options.fetch).not.toHaveBeenCalled();
    expect(options.resolveCommit).not.toHaveBeenCalled();
    await fs.destroy();
  });

  it.each([403, 429])("reports throttling HTTP %s as an error and retries on the next read", async status => {
    const options = repository(), fs = await openGithubNamespaceFuseFileSystem(options);
    await statFusePath(fs, "/owner--repo");
    options.fetch.mockResolvedValueOnce(new Response("private-token", { status, headers: { "Retry-After": "60", "X-RateLimit-Remaining": "0" } }));
    const error = await names(fs, "/owner--repo").catch(error => error);
    expect(error.code).toBe(status === 403 ? "EACCES" : "EIO");
    expect(String(error)).not.toContain("private-token");
    expect(await names(fs, "/owner--repo")).toContain("AGENTS.md");
    await fs.destroy();
  });

  it("never shares repository-scoped blobs merely because their object IDs match", async () => {
    const options = repository();
    const fetch = async (url: string, init: RequestInit) => url.includes("/other/") && url.includes("/blobs/")
      ? Response.json({ sha: blob, size: 5, encoding: "base64", content: btoa("other") }) : options.fetch(url, init);
    const fs = await openGithubNamespaceFuseFileSystem({ ...options, fetch });
    expect(await readFuseFile(fs, "/owner--first/AGENTS.md")).toEqual(encode("hello"));
    expect(await readFuseFile(fs, "/owner--other/AGENTS.md")).toEqual(encode("other"));
    await fs.destroy();
  });

  it("lists only configured and visited pairs, discovers later repositories, and pins each once", async () => {
    const options = repository();
    const fs = await openGithubNamespaceFuseFileSystem({ ...options, repositories: [{ owner: "seed", repo: "first", description: "First repository" }] });
    expect(await names(fs, "/")).toEqual(["AGENTS.md", "seed--first"]);
    expect(options.fetch).not.toHaveBeenCalled();
    expect(options.resolveCommit).not.toHaveBeenCalled();
    expect(await readFuseFile(fs, "/new--second/web/file")).toEqual(encode("hello"));
    expect(await readFuseFile(fs, "/new--second/AGENTS.md")).toEqual(encode("hello"));
    expect(await readFuseFile(fs, "/new--third/AGENTS.md")).toEqual(encode("hello"));
    expect(await names(fs, "/")).toEqual(["AGENTS.md", "seed--first", "new--second", "new--third"]);
    expect(options.resolveCommit.mock.calls.map(([request]) => [request.owner, request.repo])).toEqual([["new", "second"], ["new", "third"]]);
    expect(options.fetch.mock.calls.filter(([url]) => url.includes(`/trees/${nested}`))).toHaveLength(1);
    await fs.destroy();
  });

  it("preserves retained handles and inode identity while new repositories are opened", async () => {
    const fs = await openGithubNamespaceFuseFileSystem(repository());
    const repo = await fs.lookup(fs.root, encode("owner--first"));
    const file = await fs.lookup(repo.ino, encode("AGENTS.md"));
    const fh = await fs.open(file.ino);
    await fs.forget(file.ino, 1);
    await readFuseFile(fs, "/other--second/AGENTS.md");
    const again = await fs.lookup(repo.ino, encode("AGENTS.md"));
    expect(await fs.sameInode!(file.ino, again.ino)).toBe(true);
    expect(await fs.read(file.ino, fh, 0n, 5)).toEqual(encode("hello"));
    const other = await fs.lookup(fs.root, encode("other--second"));
    expect(await fs.sameInode!(repo.ino, other.ino)).toBe(false);
    await fs.release(file.ino, fh);
    await fs.destroy();
  });

  it("coalesces pin resolution and detaches one cancelled reader", async () => {
    const options = repository(), started = Promise.withResolvers<void>(), finish = Promise.withResolvers<string>();
    let signal: AbortSignal;
    options.resolveCommit.mockImplementationOnce(async request => { signal = request.signal; started.resolve(); return finish.promise; });
    const fs = await openGithubNamespaceFuseFileSystem(options);
    const controller = new AbortController();
    const first = readFuseFile(fs, "/owner--repo/AGENTS.md", { signal: controller.signal });
    const second = readFuseFile(fs, "/owner--repo/AGENTS.md");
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
    const first = readFuseFile(fs, "/owner--repo/AGENTS.md", { signal: controller.signal });
    await started.promise;
    controller.abort();
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    expect(signal!.aborted).toBe(true);
    expect(await readFuseFile(fs, "/owner--repo/AGENTS.md")).toEqual(encode("hello"));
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
    const pending = readFuseFile(fs, "/owner--repo/AGENTS.md");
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
    expect(await names(fs, "/owner--public")).toEqual(["web", "artifacts", "pypkgs", "tests", "docs", "unrelated", "AGENTS.md", "link"]);
    expect(await names(fs, "/owner--private")).not.toContain("web");
    await expect(readFuseFile(fs, "/owner--private/web/file")).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFuseFile(fs, "/owner--public/web/file")).toEqual(encode("hello"));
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
      expect(await node.readFile("/source/owner--repo/AGENTS.md", "utf8")).toBe("hello");
      await expect(node.writeFile("/source/owner--repo/AGENTS.md", "changed")).rejects.toMatchObject({ code: "EROFS" });
      await expect(node.mkdir("/source/new")).rejects.toMatchObject({ code: "EROFS" });
    } finally { await mounted.destroy(); await fs.destroy(); await scratch.destroy(); }
  });

  it("rejects cross-repository components and symlinks without reading their blobs", async () => {
    const options = repository(), fs = await openGithubNamespaceFuseFileSystem(options);
    for (const name of ["..", ".", "a/b", "a\\b", "a%2fb", "a?secret", ""]) {
      await expect(fs.lookup(fs.root, encode(name))).rejects.toMatchObject({ code: "EINVAL" });
    }
    await expect(readFuseFile(fs, "/owner--repo/link")).rejects.toMatchObject({ code: "ENOTSUP" });
    expect(options.fetch.mock.calls.some(([url]) => url.includes("/blobs/"))).toBe(false);
    expect(options.resolveCommit).toHaveBeenCalledOnce();
    await fs.destroy();
  });

  it.each(["main", "e".repeat(40)])("rejects invalid or mismatched authoritative pin %s", async pin => {
    const options = repository();
    options.resolveCommit.mockResolvedValue(pin);
    options.fetch.mockResolvedValue(Response.json({ sha: commit, tree: { sha: tree } }));
    const fs = await openGithubNamespaceFuseFileSystem(options);
    await expect(names(fs, "/owner--repo")).rejects.toMatchObject({ code: "EIO" });
    await fs.destroy();
  });

  it("sanitizes resolver errors and retries after failure", async () => {
    const options = repository();
    options.resolveCommit.mockRejectedValueOnce(new Error("private-token"));
    const fs = await openGithubNamespaceFuseFileSystem(options);
    const repo = await fs.lookup(fs.root, encode("owner--repo"));
    const failure = await fs.lookup(repo.ino, encode("AGENTS.md")).catch(error => error);
    expect(failure.code).toBe("EIO");
    expect(String(failure)).not.toContain("private-token");
    expect(failure.cause).toBeUndefined();
    expect(await readFuseFile(fs, "/owner--repo/AGENTS.md")).toEqual(encode("hello"));
    await fs.destroy();
  });

  it("retains a resolved pin when its commit fetch fails and is retried", async () => {
    const options = repository();
    options.fetch.mockResolvedValueOnce(new Response("limited", { status: 429 }));
    const fs = await openGithubNamespaceFuseFileSystem(options);
    await expect(names(fs, "/owner--repo")).rejects.toMatchObject({ code: "EIO" });
    expect(await readFuseFile(fs, "/owner--repo/AGENTS.md")).toEqual(encode("hello"));
    expect(options.resolveCommit).toHaveBeenCalledOnce();
    await fs.destroy();
  });

  it("shares request and cache limits across repositories", async () => {
    const options = repository();
    const fs = await openGithubNamespaceFuseFileSystem({ ...options, limits: { maxRequests: 4 } });
    await readFuseFile(fs, "/owner--first/AGENTS.md");
    await expect(readFuseFile(fs, "/owner--second/AGENTS.md")).rejects.toMatchObject({ code: "EFBIG" });
    expect(options.fetch).toHaveBeenCalledTimes(4);
    await fs.destroy();
    const limited = repository();
    const cached = await openGithubNamespaceFuseFileSystem({ ...limited, limits: { maxCacheBytes: 3000 } });
    await readFuseFile(cached, "/owner--first/AGENTS.md");
    await readFuseFile(cached, "/owner--second/AGENTS.md");
    await readFuseFile(cached, "/owner--first/AGENTS.md");
    expect(limited.fetch.mock.calls.filter(([url]) => url.includes("/first/git/trees/"))).toHaveLength(2);
    expect(limited.resolveCommit).toHaveBeenCalledTimes(2);
    await cached.destroy();
  });

  it("bounds total repository discovery, requests, retained inodes, and open handles", async () => {
    const options = repository();
    const fs = await openGithubNamespaceFuseFileSystem({ ...options, limits: { maxRepositories: 1, maxRequests: 3, maxHandles: 1 } });
    expect(await readFuseFile(fs, "/owner--repo/AGENTS.md")).toEqual(encode("hello"));
    await expect(statFusePath(fs, "/owner--another")).rejects.toMatchObject({ code: "ENFILE" });
    await expect(readFuseFile(fs, "/owner--repo/web/file")).rejects.toMatchObject({ code: "EFBIG" });
    const dh = await fs.opendir(fs.root);
    await expect(fs.opendir(fs.root)).rejects.toMatchObject({ code: "EMFILE" });
    await fs.releasedir(fs.root, dh);
    await fs.destroy();
    const tiny = await openGithubNamespaceFuseFileSystem({ ...repository(), limits: { maxInodes: 3 } });
    await tiny.lookup(tiny.root, encode("owner--repo"));
    await expect(tiny.lookup(tiny.root, encode("owner--another"))).rejects.toMatchObject({ code: "ENFILE" });
    await tiny.destroy();
  });

  it.each([
    { repositories: [{ owner: "first", repo: "repo", description: "First" }, { owner: "second", repo: "repo", description: "Second" }], path: "/" },
    { repositories: [{ owner: "owner", repo: "first", description: "First" }, { owner: "owner", repo: "second", description: "Second" }], path: "/" },
  ])("bounds virtual directory listings too ($path)", async ({ repositories, path }) => {
    const options = repository();
    const fs = await openGithubNamespaceFuseFileSystem({ ...options, repositories, limits: { maxTreeEntries: 1 } });
    await expect(names(fs, path)).rejects.toMatchObject({ code: "EFBIG" });
    expect(options.fetch).not.toHaveBeenCalled();
    await fs.destroy();
  });

  it("bounds concurrent resolver readers and preserves stable directory cookies", async () => {
    const options = repository(), started = Promise.withResolvers<void>(), finish = Promise.withResolvers<string>();
    options.resolveCommit.mockImplementationOnce(async () => { started.resolve(); return finish.promise; });
    const fs = await openGithubNamespaceFuseFileSystem({ ...options, repositories: [{ owner: "owner", repo: "first", description: "First" }], limits: { maxPendingReads: 1 } });
    const dh = await fs.opendir(fs.root);
    const page = await fs.readdir(fs.root, dh, 0n, 2);
    const waiting = names(fs, "/owner--second");
    await started.promise;
    await expect(names(fs, "/owner--second")).rejects.toMatchObject({ code: "EBUSY" });
    finish.resolve(commit);
    await waiting;
    const next = await fs.readdir(fs.root, dh, page.entries[1]!.nextOffset, 1);
    expect(next.entries.map(e => new TextDecoder().decode(e.name))).toEqual(["owner--second"]);
    await fs.destroy();
  });
});
