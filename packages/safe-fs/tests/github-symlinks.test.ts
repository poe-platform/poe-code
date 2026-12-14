import { describe, expect, it, vi } from "vitest";
import { openGithubFuseFileSystem, openGithubNamespaceFuseFileSystem } from "../src/fs/github/index.js";
import { createMemoryFuseFileSystem, createMountFuseFileSystem, readFuseFile, statFusePath } from "../src/core.js";
import { readFuseDirectory } from "../src/runtime-core.js";
import { createNodeFsBridge } from "../src/node/filesystem.js";

const encode = (text: string) => new TextEncoder().encode(text);
const commit = "a".repeat(40), root = "b".repeat(40), claude = "c".repeat(40), skills = "d".repeat(40);

function repository(target: string | Uint8Array = "../skills") {
  let next = 1;
  const responses = new Map<string, unknown>();
  const file = (path: string, content: string | Uint8Array, mode = "100644") => {
    const bytes = typeof content === "string" ? encode(content) : content;
    const sha = (next++).toString(16).padStart(40, "0");
    responses.set(`git/blobs/${sha}`, { sha, size: bytes.length, encoding: "base64", content: Buffer.from(bytes).toString("base64") });
    return { path, mode, type: "blob", sha, size: bytes.length };
  };
  responses.set(`git/commits/${commit}`, { sha: commit, tree: { sha: root } });
  responses.set(`git/trees/${root}`, { sha: root, truncated: false, tree: [
    { path: ".claude", mode: "040000", type: "tree", sha: claude },
    { path: "skills", mode: "040000", type: "tree", sha: skills },
    file("AGENTS.md", "repository instructions"),
    file("alias", ".claude/skills", "120000"),
    file("hidden", "skills", "120000"),
  ] });
  responses.set(`git/trees/${claude}`, { sha: claude, truncated: false, tree: [
    file("skills", target, "120000"),
  ] });
  responses.set(`git/trees/${skills}`, { sha: skills, truncated: false, tree: [
    file("run-unit-tests", "Read the test instructions."),
    file("up", "..", "120000"),
    file("loop", "loop", "120000"),
  ] });
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    expect(init).toMatchObject({ method: "GET", redirect: "error", credentials: "omit" });
    const path = new URL(url).pathname.split("/").slice(4).join("/");
    const response = responses.get(path);
    if (response === undefined) throw new Error(`Unexpected request: ${url}`);
    return Response.json(response);
  });
  return { fetch, resolveCommit: vi.fn(async () => commit) };
}

describe("GitHub repository symlinks", () => {
  it("lazily follows linked skill directories and chains at the pinned revision", async () => {
    const options = repository();
    const fs = await openGithubFuseFileSystem({ ...options, owner: "owner", repo: "repo", ref: commit });
    try {
      expect((await statFusePath(fs, "/.claude/skills", { followFinal: false })).type).toBe("symlink");
      expect((await readFuseDirectory(fs, "/.claude")).map(entry => entry.type)).toEqual(["symlink"]);
      expect(options.fetch.mock.calls.some(([url]) => url.includes("/blobs/"))).toBe(false);
      expect(await readFuseFile(fs, "/.claude/skills/run-unit-tests")).toEqual(encode("Read the test instructions."));
      expect(await readFuseFile(fs, "/alias/up/AGENTS.md")).toEqual(encode("repository instructions"));
      const requests = options.fetch.mock.calls.length;
      expect(await readFuseFile(fs, "/alias/run-unit-tests")).toEqual(encode("Read the test instructions."));
      expect(options.fetch).toHaveBeenCalledTimes(requests);
      expect(options.fetch.mock.calls.filter(([url]) => url.includes("/commits/"))).toHaveLength(1);
    } finally { await fs.destroy(); }
  });

  it.each([
    ["relative escape", "../../owner--other/AGENTS.md", "", "EACCES"],
    ["nested escape", "../skills/up/../owner--other/AGENTS.md", "", "EACCES"],
    ["operand suffix escape", "../skills/up", "/../owner--other/AGENTS.md", "EACCES"],
    ["scratch escape", "../../scratch", "", "EACCES"],
    ["absolute scratch path", "/scratch", "", "ENOENT"],
    ["absolute sibling path", "/owner--other/AGENTS.md", "", "ENOENT"],
    ["self loop", "skills", "", "ELOOP"],
    ["chain loop", "../alias", "", "ELOOP"],
    ["dangling target", "../missing", "", "ENOENT"],
    ["empty target", "", "", "ENOENT"],
    ["NUL target", "../skills\0", "", "EIO"],
  ])("confines %s within its repository", async (_label, target, suffix, code) => {
    const options = repository(target);
    const fs = await openGithubNamespaceFuseFileSystem(options);
    const scratch = createMemoryFuseFileSystem();
    const mounted = createMountFuseFileSystem([{ path: "/", core: scratch, readOnly: false }, { path: "/source", core: fs, readOnly: false }]);
    const node = createNodeFsBridge(mounted);
    try {
      await node.writeFile("/scratch", "private scratch");
      await expect(node.readFile(`/source/owner--repo/.claude/skills${suffix}`)).rejects.toMatchObject({ code });
      expect(options.resolveCommit.mock.calls).toHaveLength(1);
      expect(options.fetch.mock.calls.every(([url]) => url.startsWith("https://api.github.com/repos/owner/repo/"))).toBe(true);
      expect(await node.readFile("/scratch", "utf8")).toBe("private scratch");
    } finally { await mounted.destroy(); await fs.destroy(); await scratch.destroy(); }
  });

  it("roots absolute targets in their repository and rejects writes through links", async () => {
    const fs = await openGithubNamespaceFuseFileSystem(repository("/skills"));
    const scratch = createMemoryFuseFileSystem();
    const mounted = createMountFuseFileSystem([{ path: "/", core: scratch, readOnly: false }, { path: "/source", core: fs, readOnly: false }]);
    const node = createNodeFsBridge(mounted);
    try {
      const path = "/source/owner--repo/.claude/skills/run-unit-tests";
      expect(await node.readFile(path, "utf8")).toBe("Read the test instructions.");
      await expect(node.writeFile(path, "changed")).rejects.toMatchObject({ code: "EROFS" });
      await expect(node.unlink(path)).rejects.toMatchObject({ code: "EROFS" });
      await expect(node.mkdir("/source/owner--repo/.claude/skills/new")).rejects.toMatchObject({ code: "EROFS" });
      expect(await node.readFile(path, "utf8")).toBe("Read the test instructions.");
      // Ordinary navigation may still leave a repository when no link was followed.
      expect(await node.readFile("/source/owner--repo/../owner--other/AGENTS.md", "utf8")).toBe("repository instructions");
    } finally { await mounted.destroy(); await fs.destroy(); await scratch.destroy(); }
  });

  it("applies exclusions to linked targets before fetching the hidden directory", async () => {
    const options = repository();
    const fs = await openGithubNamespaceFuseFileSystem({ ...options, exclude: ({ path }) => path === "/skills" });
    try {
      await expect(readFuseFile(fs, "/owner--repo/.claude/skills/run-unit-tests")).rejects.toMatchObject({ code: "ENOENT" });
      await expect(readFuseFile(fs, "/owner--repo/hidden/run-unit-tests")).rejects.toMatchObject({ code: "ENOENT" });
      expect(options.fetch.mock.calls.some(([url]) => url.endsWith(`trees/${skills}`))).toBe(false);
    } finally { await fs.destroy(); }
  });

  it("returns owned link bytes and refuses non-links and non-UTF8 traversal", async () => {
    const fs = await openGithubFuseFileSystem({ ...repository(Uint8Array.of(255)), owner: "owner", repo: "repo", ref: commit });
    try {
      const parent = await fs.lookup(fs.root, encode(".claude"));
      const link = await fs.lookup(parent.ino, encode("skills"));
      const target = await fs.readlink(link.ino);
      expect(target).toEqual(Uint8Array.of(255));
      target[0] = 1;
      expect(await fs.readlink(link.ino)).toEqual(Uint8Array.of(255));
      await expect(fs.readlink(parent.ino)).rejects.toMatchObject({ code: "EINVAL" });
      await expect(readFuseFile(fs, "/.claude/skills")).rejects.toMatchObject({ code: "EINVAL" });
      await fs.forget(link.ino, 1);
      await fs.forget(parent.ino, 1);
    } finally { await fs.destroy(); }
  });

  it("bounds link blobs before downloading them", async () => {
    const options = repository();
    const fs = await openGithubFuseFileSystem({ ...options, owner: "owner", repo: "repo", ref: commit, limits: { maxBlobBytes: 8 } });
    try {
      await expect(readFuseFile(fs, "/.claude/skills/run-unit-tests")).rejects.toMatchObject({ code: "EFBIG" });
      expect(options.fetch.mock.calls.some(([url]) => url.includes("/blobs/"))).toBe(false);
    } finally { await fs.destroy(); }
  });

  it("cancels pending link transport and allows another read", async () => {
    const options = repository();
    const fs = await openGithubFuseFileSystem({ ...options, owner: "owner", repo: "repo", ref: commit });
    try {
      const parent = await fs.lookup(fs.root, encode(".claude"));
      const link = await fs.lookup(parent.ino, encode("skills"));
      const started = Promise.withResolvers<AbortSignal>();
      options.fetch.mockImplementationOnce(async (_url, init) => {
        const signal = init.signal!;
        started.resolve(signal);
        return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
      });
      const controller = new AbortController();
      const reason = new Error("cancel link read");
      const reading = fs.readlink(link.ino, { signal: controller.signal });
      const aborted = expect(reading).rejects.toBe(reason);
      const transport = await started.promise;
      controller.abort(reason);
      await aborted;
      expect(transport.aborted).toBe(true);
      expect(await fs.readlink(link.ino)).toEqual(encode("../skills"));
      await fs.forget(link.ino, 1);
      await fs.forget(parent.ino, 1);
    } finally { await fs.destroy(); }
  });
});
