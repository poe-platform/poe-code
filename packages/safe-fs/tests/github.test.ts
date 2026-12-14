import { describe, expect, it, vi } from "vitest";
import { openGithubFuseFileSystem } from "../src/fs/github/index.js";
import { readFuseFile, statFusePath } from "../src/core.js";

const commit = "a".repeat(40), root = "b".repeat(40), tree = "c".repeat(40), blob = "d".repeat(40);
const bytes = new Uint8Array([0, 128, 255, 10]);
function repository() {
  const responses = new Map<string, unknown>([
    ["", { default_branch: "main" }],
    ["commits/refs%2Fheads%2Fmain", commit],
    ["commits/HEAD", commit],
    [`git/commits/${commit}`, { sha: commit, tree: { sha: root } }],
    [`git/trees/${root}`, { sha: root, truncated: false, tree: [
      { path: "src", mode: "040000", type: "tree", sha: tree },
      { path: "AGENTS.md", mode: "100644", type: "blob", sha: blob, size: 4 },
    ] }],
    [`git/trees/${tree}`, { sha: tree, truncated: false, tree: [
      { path: "file", mode: "100755", type: "blob", sha: blob, size: 4 },
    ] }],
    [`git/blobs/${blob}`, { sha: blob, size: 4, encoding: "base64", content: "AID/Cg==\n" }],
  ]);
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    expect(init).toMatchObject({ method: "GET", redirect: "error", credentials: "omit" });
    expect(url === "https://api.github.com/repos/owner/repo" || url.startsWith("https://api.github.com/repos/owner/repo/")).toBe(true);
    const key = new URL(url).pathname.split("/").slice(4).join("/");
    expect(responses.has(key)).toBe(true);
    if (key.startsWith("commits/")) {
      expect(new Headers(init.headers).get("Accept")).toBe("application/vnd.github.sha");
      return new Response(responses.get(key) as string);
    }
    return Response.json(responses.get(key));
  });
  return { responses, fetch };
}

describe("pinned GitHub filesystem", () => {
  it.each(["release/current", commit])("uses default branch %s even when a branch named HEAD points elsewhere", async branch => {
    const current = "e".repeat(40);
    const { fetch: other, responses } = repository();
    responses.set(`commits/${encodeURIComponent(`refs/heads/${branch}`)}`, current);
    responses.set(`git/commits/${current}`, { sha: current, tree: { sha: root } });
    const fetch = vi.fn(async (url: string, init: RequestInit) => url === "https://api.github.com/repos/owner/repo"
      ? Response.json({ default_branch: branch }) : other(url, init));
    const fs = await openGithubFuseFileSystem({ owner: "owner", repo: "repo", fetch });
    try {
      expect(fs.commit.sha).toBe(current);
      expect(await readFuseFile(fs, "/AGENTS.md")).toEqual(bytes);
      expect(fetch.mock.calls.some(([url]) => url.endsWith("/commits/HEAD"))).toBe(false);
      expect(fetch.mock.calls.filter(([url]) => url === "https://api.github.com/repos/owner/repo")).toHaveLength(1);
    } finally { await fs.destroy(); }
  });

  it.each(["HEAD", commit])("preserves explicit ref %s without resolving the default branch", async ref => {
    const { fetch } = repository();
    const fs = await openGithubFuseFileSystem({ owner: "owner", repo: "repo", ref, fetch });
    try {
      expect(fs.commit.sha).toBe(commit);
      expect(fetch.mock.calls.some(([url]) => url === "https://api.github.com/repos/owner/repo")).toBe(false);
    } finally { await fs.destroy(); }
  });

  it.each([undefined, null, "", 7])("refuses missing or malformed default branch %s before resolving source", async branch => {
    const fetch = vi.fn(async () => Response.json({ default_branch: branch }));
    await expect(openGithubFuseFileSystem({ owner: "owner", repo: "repo", fetch })).rejects.toMatchObject({ code: "EIO" });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("pins once and lazily caches only visited trees and selected blobs", async () => {
    const { fetch, responses } = repository();
    const fs = await openGithubFuseFileSystem({ owner: "owner", repo: "repo", fetch });
    expect(fs.commit).toEqual({ sha: commit, tree: root });
    expect(fetch).toHaveBeenCalledTimes(3);
    responses.set("commits/refs%2Fheads%2Fmain", "e".repeat(40));
    const dh = await fs.opendir(fs.root);
    const page = await fs.readdir(fs.root, dh, 0n, 1);
    expect(page.entries.map(e => new TextDecoder().decode(e.name))).toEqual(["src"]);
    expect(fetch).toHaveBeenCalledTimes(4);
    expect((await fs.readdir(fs.root, dh, page.entries[0]!.nextOffset, 5)).entries).toHaveLength(1);
    expect((await fs.readdir(fs.root, dh, 0n, 5)).entries).toHaveLength(2);
    expect(await readFuseFile(fs, "/src/file")).toEqual(bytes);
    expect(await readFuseFile(fs, "/AGENTS.md")).toEqual(bytes);
    expect(fetch).toHaveBeenCalledTimes(6);
    await fs.releasedir(fs.root, dh);
    await fs.destroy();
  });

  it("preserves binary positioned reads and retained handles after forget", async () => {
    const { fetch } = repository();
    const fs = await openGithubFuseFileSystem({ owner: "owner", repo: "repo", fetch });
    const { ino } = await fs.lookup(fs.root, new TextEncoder().encode("AGENTS.md"));
    const fh = await fs.open(ino);
    await fs.forget(ino, 1);
    expect(await fs.read(ino, fh, 1n, 2)).toEqual(bytes.slice(1, 3));
    expect(await fs.read(ino, fh, 100n, 4)).toEqual(new Uint8Array());
    await fs.release(ino, fh);
    await expect(fs.getattr(ino)).rejects.toMatchObject({ code: "EBADF" });
    await fs.destroy();
  });

  it("excludes directories from both enumeration and descendant access", async () => {
    const { fetch } = repository();
    const fs = await openGithubFuseFileSystem({ owner: "owner", repo: "repo", fetch, exclude: path => path === "/src" });
    const dh = await fs.opendir(fs.root);
    expect((await fs.readdir(fs.root, dh, 0n, 10)).entries.map(e => new TextDecoder().decode(e.name))).toEqual(["AGENTS.md"]);
    await expect(readFuseFile(fs, "/src/file")).rejects.toMatchObject({ code: "ENOENT" });
    expect(fetch).toHaveBeenCalledTimes(4);
    await fs.destroy();
  });

  it.each([true, undefined])("refuses incomplete tree listings (%s)", async truncated => {
    const { fetch, responses } = repository();
    responses.set(`git/trees/${root}`, { sha: root, truncated, tree: [] });
    const fs = await openGithubFuseFileSystem({ owner: "owner", repo: "repo", fetch });
    await expect(statFusePath(fs, "/anything")).rejects.toMatchObject({ code: "EIO" });
    await fs.destroy();
  });
});

describe("GitHub admission and lifecycle", () => {
  it.each(["..", ".", "", "a/b", "a\\b", "a\0b", "a\nb", "\ud800", "x".repeat(256)])("rejects hostile tree name %j", async path => {
    const { fetch, responses } = repository();
    responses.set(`git/trees/${root}`, { sha: root, truncated: false, tree: [{ path, sha: blob, mode: "100644", type: "blob", size: 4 }] });
    const fs = await openGithubFuseFileSystem({ owner: "owner", repo: "repo", fetch });
    await expect(statFusePath(fs, "/file")).rejects.toMatchObject({ code: "EIO" });
    await fs.destroy();
  });

  it.each([
    { size: -1 }, { size: 1.5 }, { size: Number.MAX_SAFE_INTEGER + 1 }, { size: "4" }, { size: null },
    { sha: "../outside" }, { mode: "100600" }, { type: "tree" },
  ])("rejects hostile entry metadata %j", async changes => {
    const { fetch, responses } = repository();
    responses.set(`git/trees/${root}`, { sha: root, truncated: false, tree: [{ path: "file", sha: blob, mode: "100644", type: "blob", size: 4, ...changes }] });
    const fs = await openGithubFuseFileSystem({ owner: "owner", repo: "repo", fetch });
    await expect(statFusePath(fs, "/file")).rejects.toMatchObject({ code: "EIO" });
    await fs.destroy();
  });

  it("rejects duplicate names instead of choosing an ambiguous entry", async () => {
    const { fetch, responses } = repository();
    const entry = { path: "file", sha: blob, mode: "100644", type: "blob", size: 4 };
    responses.set(`git/trees/${root}`, { sha: root, truncated: false, tree: [entry, entry] });
    const fs = await openGithubFuseFileSystem({ owner: "owner", repo: "repo", fetch });
    await expect(statFusePath(fs, "/file")).rejects.toMatchObject({ code: "EIO" });
    await fs.destroy();
  });

  it.each([{ owner: ".." }, { repo: "a/b" }, { owner: "a?token=secret" }, { ref: "../main" }, { ref: "refs//main" }, { ref: "a%2fb" }, { ref: "a\0b" }])("rejects unsafe repository/ref input %j before transport", async input => {
    const { fetch } = repository();
    await expect(openGithubFuseFileSystem({ owner: "owner", repo: "repo", fetch, ...input })).rejects.toMatchObject({ code: "EINVAL" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("encodes a branch ref as one API parameter", async () => {
    const { fetch, responses } = repository();
    responses.set("commits/feature%2Ftest", responses.get("commits/HEAD"));
    const fs = await openGithubFuseFileSystem({ owner: "owner", repo: "repo", ref: "feature/test", fetch });
    expect(fs.commit.sha).toBe(commit);
    await fs.destroy();
  });

  it("never traverses submodules", async () => {
    const { fetch, responses } = repository();
    responses.set(`git/trees/${root}`, { sha: root, truncated: false, tree: [{ path: "link", sha: blob, mode: "160000", type: "commit" }] });
    const fs = await openGithubFuseFileSystem({ owner: "owner", repo: "repo", fetch });
    await expect(readFuseFile(fs, "/link/file")).rejects.toMatchObject({ code: "ENOTSUP" });
    expect(fetch).toHaveBeenCalledTimes(4);
    await fs.destroy();
  });

  it.each(["AID/Cg=", "AID/Cg== ", "AID/Cg$=", "AID/Ch=="])("refuses invalid or noncanonical base64 %j", async content => {
    const { fetch, responses } = repository();
    responses.set(`git/blobs/${blob}`, { sha: blob, size: 4, encoding: "base64", content });
    const fs = await openGithubFuseFileSystem({ owner: "owner", repo: "repo", fetch });
    await expect(readFuseFile(fs, "/AGENTS.md")).rejects.toMatchObject({ code: "EIO" });
    await fs.destroy();
  });

  it.each([
    { maxRequests: 3 }, { maxTreeEntries: 1 }, { maxBlobBytes: 3 }, { maxResponseBytes: 200 },
  ])("enforces request/tree/blob/response limits %j", async limits => {
    const { fetch } = repository();
    const fs = await openGithubFuseFileSystem({ owner: "owner", repo: "repo", fetch, limits });
    await expect(readFuseFile(fs, "/AGENTS.md")).rejects.toMatchObject({ code: "EFBIG" });
    await fs.destroy();
  });

  it("bounds retained inodes and handles and restores capacity on release", async () => {
    const { fetch } = repository();
    const fs = await openGithubFuseFileSystem({ owner: "owner", repo: "repo", fetch, limits: { maxInodes: 2, maxHandles: 1 } });
    const entry = await fs.lookup(fs.root, new TextEncoder().encode("AGENTS.md"));
    await expect(fs.lookup(fs.root, new TextEncoder().encode("src"))).rejects.toMatchObject({ code: "ENFILE" });
    const fh = await fs.open(entry.ino);
    await expect(fs.opendir(fs.root)).rejects.toMatchObject({ code: "EMFILE" });
    await fs.release(entry.ino, fh);
    await fs.forget(entry.ino, 1);
    const dh = await fs.opendir(fs.root);
    await fs.releasedir(fs.root, dh);
    await fs.destroy();
  });

  it("evicts bounded cache entries without invalidating directory cookies", async () => {
    const { fetch } = repository();
    const fs = await openGithubFuseFileSystem({ owner: "owner", repo: "repo", fetch, limits: { maxCacheBytes: 700 } });
    const dh = await fs.opendir(fs.root);
    const page = await fs.readdir(fs.root, dh, 0n, 1);
    await readFuseFile(fs, "/AGENTS.md");
    const next = await fs.readdir(fs.root, dh, page.entries[0]!.nextOffset, 1);
    expect(new TextDecoder().decode(next.entries[0]!.name)).toBe("AGENTS.md");
    expect(fetch.mock.calls.filter(([url]) => url.endsWith(`/trees/${root}`))).toHaveLength(2);
    await fs.destroy();
  });

  it("refuses every mutation before any transport or source acquisition", async () => {
    const { fetch } = repository();
    const fs = await openGithubFuseFileSystem({ owner: "owner", repo: "repo", fetch });
    for (const name of ["create", "createAnonymous", "mkdir", "unlink", "rmdir", "removeTree", "removeRecursive", "rename", "checkLink", "link", "symlink", "publish", "publishBatch", "publishSymlink", "trashPut", "trashRestore", "prepareTreeCleanup", "write", "append", "setattr"]) {
      const method = Reflect.get(fs, name) as (...args: unknown[]) => Promise<unknown>;
      await expect(method(fs.root)).rejects.toMatchObject({ code: "EROFS" });
    }
    await expect(fs.open(fs.root, { access: "write" })).rejects.toMatchObject({ code: "EROFS" });
    await expect(fs.access(fs.root, 2)).rejects.toMatchObject({ code: "EROFS" });
    expect(fetch).toHaveBeenCalledTimes(3);
    await fs.destroy();
    await expect(fs.getattr(fs.root)).rejects.toMatchObject({ code: "EBADF" });
  });

  it("sanitizes transport failures and auth/redirect response bodies", async () => {
    for (const failure of [new Error("Bearer private-token"), new Response("private-token", { status: 401 }), new Response("private-token", { status: 302, headers: { Location: "https://evil.invalid" } })]) {
      const fetch = async () => { if (failure instanceof Error) throw failure; return failure; };
      const error = await openGithubFuseFileSystem({ owner: "owner", repo: "repo", fetch }).catch(error => error);
      expect(error.code).toBe(failure instanceof Response && failure.status === 401 ? "EACCES" : "EIO");
      expect(String(error)).not.toContain("private-token");
      expect(error.cause).toBeUndefined();
    }
  });

  it("coalesces reads without letting one cancelled reader poison another", async () => {
    const { fetch } = repository();
    const fs = await openGithubFuseFileSystem({ owner: "owner", repo: "repo", fetch });
    const started = Promise.withResolvers<void>(), finish = Promise.withResolvers<Response>();
    let transportSignal: AbortSignal;
    fetch.mockImplementationOnce(async (_url, init) => { transportSignal = init.signal!; started.resolve(); return finish.promise; });
    const abort = new AbortController();
    const first = fs.lookup(fs.root, new TextEncoder().encode("AGENTS.md"), { signal: abort.signal });
    const second = fs.lookup(fs.root, new TextEncoder().encode("AGENTS.md"));
    await started.promise;
    const reason = new Error("caller cancelled");
    abort.abort(reason);
    await expect(first).rejects.toBe(reason);
    expect(transportSignal!.aborted).toBe(false);
    finish.resolve(Response.json({ sha: root, truncated: false, tree: [{ path: "AGENTS.md", mode: "100644", type: "blob", sha: blob, size: 4 }] }));
    await second;
    expect(await readFuseFile(fs, "/AGENTS.md")).toEqual(bytes);
    expect(fetch).toHaveBeenCalledTimes(5);
    await fs.destroy();
  });

  it("cancels the last reader, never caches the failed read, and retries", async () => {
    const { fetch } = repository();
    const fs = await openGithubFuseFileSystem({ owner: "owner", repo: "repo", fetch });
    const started = Promise.withResolvers<void>();
    let transportSignal: AbortSignal;
    fetch.mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
      transportSignal = init.signal!;
      transportSignal.addEventListener("abort", () => reject(transportSignal.reason), { once: true });
      started.resolve();
    }));
    const abort = new AbortController();
    const read = readFuseFile(fs, "/AGENTS.md", { signal: abort.signal });
    await started.promise;
    abort.abort();
    await expect(read).rejects.toMatchObject({ name: "AbortError" });
    expect(transportSignal!.aborted).toBe(true);
    expect(await readFuseFile(fs, "/AGENTS.md")).toEqual(bytes);
    expect(fetch).toHaveBeenCalledTimes(6);
    await fs.destroy();
  });

  it("destroy cancels transport, drains operations, and is idempotent", async () => {
    const { fetch } = repository();
    const fs = await openGithubFuseFileSystem({ owner: "owner", repo: "repo", fetch });
    const started = Promise.withResolvers<void>();
    let transportSignal: AbortSignal;
    fetch.mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
      transportSignal = init.signal!;
      transportSignal.addEventListener("abort", () => reject(transportSignal.reason), { once: true });
      started.resolve();
    }));
    const read = readFuseFile(fs, "/AGENTS.md");
    const failed = expect(read).rejects.toMatchObject({ code: "EBADF" });
    await started.promise;
    const destroying = fs.destroy();
    expect(fs.destroy()).toBe(destroying);
    await Promise.all([failed, destroying]);
    expect(transportSignal!.aborted).toBe(true);
    await expect(fs.opendir(fs.root)).rejects.toMatchObject({ code: "EBADF" });
  });
});

it("mounts a repository beside writable scratch for Node fs", async () => {
  const { createMemoryFuseFileSystem, createMountFuseFileSystem } = await import("../src/core.js");
  const { createNodeFsBridge } = await import("../src/node/filesystem.js");
  const { fetch } = repository();
  const repo = await openGithubFuseFileSystem({ owner: "owner", repo: "repo", fetch });
  const scratch = createMemoryFuseFileSystem();
  // A writable mount flag cannot grant writes through the read-only provider.
  const mounted = createMountFuseFileSystem([{ path: "/", core: scratch, readOnly: false }, { path: "/repo", core: repo, readOnly: false }]);
  const node = createNodeFsBridge(mounted);
  try {
    expect(await node.readFile("/repo/AGENTS.md")).toEqual(Buffer.from(bytes));
    await node.writeFile("/result", "scratch");
    expect(await node.readFile("/result", "utf8")).toBe("scratch");
    await expect(node.writeFile("/repo/new", "no")).rejects.toMatchObject({ code: "EROFS" });
  } finally { await mounted.destroy(); await repo.destroy(); await scratch.destroy(); }
});

it("bounds concurrent requests and waiters, including cancelled noncooperative transports", async () => {
  const { fetch } = repository();
  const fs = await openGithubFuseFileSystem({ owner: "owner", repo: "repo", fetch, limits: { maxConcurrentRequests: 1, maxPendingReads: 1 } });
  const entry = await fs.lookup(fs.root, new TextEncoder().encode("src"));
  const started = Promise.withResolvers<void>(), finish = Promise.withResolvers<Response>();
  fetch.mockImplementationOnce(async () => { started.resolve(); return finish.promise; });
  const controller = new AbortController();
  const waiting = fs.lookup(entry.ino, new TextEncoder().encode("file"), { signal: controller.signal });
  await started.promise;
  await expect(fs.lookup(entry.ino, new TextEncoder().encode("file"))).rejects.toMatchObject({ code: "EBUSY" });
  controller.abort();
  await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
  await expect(readFuseFile(fs, "/AGENTS.md")).rejects.toMatchObject({ code: "EBUSY" });
  const cancelled = vi.fn();
  finish.resolve(new Response(new ReadableStream({ cancel: cancelled })));
  await fs.destroy();
  expect(cancelled).toHaveBeenCalledOnce();
});

it("bounds request duration without leaking transport errors", async () => {
  vi.useFakeTimers();
  try {
    const fetch = vi.fn((_url: string, init: RequestInit): Promise<Response> => new Promise((_resolve, reject) => {
      init.signal!.addEventListener("abort", () => reject(new Error("private transport error")), { once: true });
    }));
    const pending = openGithubFuseFileSystem({ owner: "owner", repo: "repo", fetch, limits: { requestTimeoutMs: 10 } });
    const failed = expect(pending).rejects.toMatchObject({ code: "ETIMEDOUT" });
    await vi.advanceTimersByTimeAsync(10);
    await failed;
  } finally { vi.useRealTimers(); }
});

it.each(["cancel", "succeed"])("allows managed transport waits beyond 30 seconds until callers %s", async outcome => {
  vi.useFakeTimers();
  try {
    const { fetch } = repository();
    const fs = await openGithubFuseFileSystem({ owner: "owner", repo: "repo", fetch });
    const finish = Promise.withResolvers<Response>();
    let transportSignal: AbortSignal;
    fetch.mockImplementationOnce(async (_url, init) => { transportSignal = init.signal!; return finish.promise; });
    const controller = new AbortController();
    const pending = fs.lookup(fs.root, new TextEncoder().encode("AGENTS.md"), { signal: controller.signal });
    const settled = vi.fn();
    void pending.then(settled, settled);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settled).not.toHaveBeenCalled();
    expect(transportSignal!.aborted).toBe(false);
    if (outcome === "cancel") {
      controller.abort();
      await expect(pending).rejects.toMatchObject({ name: "AbortError" });
      expect(transportSignal!.aborted).toBe(true);
    }
    finish.resolve(Response.json({ sha: root, truncated: false, tree: [{ path: "AGENTS.md", mode: "100644", type: "blob", sha: blob, size: 4 }] }));
    if (outcome === "succeed") await expect(pending).resolves.toMatchObject({ attr: { size: 4n } });
    await fs.destroy();
  } finally { vi.useRealTimers(); }
});

it.each([commit, commit.toUpperCase()])("validates an immutable commit pin %s against returned metadata", async ref => {
  const { fetch, responses } = repository();
  responses.set(`git/commits/${commit}`, { sha: "e".repeat(40), tree: { sha: root } });
  await expect(openGithubFuseFileSystem({ owner: "owner", repo: "repo", ref, fetch })).rejects.toMatchObject({ code: "EIO" });
  responses.set(`git/commits/${commit}`, { sha: commit, tree: { sha: root } });
  const fs = await openGithubFuseFileSystem({ owner: "owner", repo: "repo", ref, fetch });
  expect(fs.commit).toEqual({ sha: commit, tree: root });
  await fs.destroy();
});

it("cancels and releases response bodies when destruction interrupts a read", async () => {
  const { fetch } = repository();
  const fs = await openGithubFuseFileSystem({ owner: "owner", repo: "repo", fetch });
  const started = Promise.withResolvers<void>();
  const cancel = vi.fn();
  fetch.mockImplementationOnce(async () => new Response(new ReadableStream({ pull() { started.resolve(); }, cancel })));
  const pending = readFuseFile(fs, "/AGENTS.md");
  const failed = expect(pending).rejects.toMatchObject({ code: "EBADF" });
  await started.promise;
  await fs.destroy();
  await failed;
  expect(cancel).toHaveBeenCalledOnce();
});

it("does not cache malformed blobs and rejects a mismatched immutable object", async () => {
  const { fetch, responses } = repository();
  const valid = responses.get(`git/blobs/${blob}`);
  responses.set(`git/blobs/${blob}`, { sha: "e".repeat(40), size: 4, encoding: "base64", content: "AID/Cg==" });
  const fs = await openGithubFuseFileSystem({ owner: "owner", repo: "repo", fetch });
  await expect(readFuseFile(fs, "/AGENTS.md")).rejects.toMatchObject({ code: "EIO" });
  responses.set(`git/blobs/${blob}`, valid);
  expect(await readFuseFile(fs, "/AGENTS.md")).toEqual(bytes);
  expect(fetch).toHaveBeenCalledTimes(6);
  await fs.destroy();
});

it("owns response bytes when a streaming transport reuses its chunk buffer", async () => {
  const input = new TextEncoder().encode(JSON.stringify({ sha: commit, tree: { sha: root } }));
  let offset = 0;
  const chunk = new Uint8Array(1);
  const fetch = async () => new Response(new ReadableStream({
    pull(controller) {
      if (offset === input.length) { controller.close(); return; }
      chunk[0] = input[offset++]!;
      controller.enqueue(chunk);
    },
  }, { highWaterMark: 0 }));
  const fs = await openGithubFuseFileSystem({ owner: "owner", repo: "repo", ref: commit, fetch });
  expect(fs.commit.sha).toBe(commit);
  await fs.destroy();
});
