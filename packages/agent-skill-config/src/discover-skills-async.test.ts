import { afterEach, expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import { FsError, mkdirFusePath, renameFusePath, writeFuseFile } from "@poe-platform/safe-fs/runtime-core";
import type { FuseEntry, FuseFileSystem } from "@poe-platform/safe-fs/runtime-core";
import { discoverSkillsAsync } from "./discover-skills-async.js";

const stores: FuseFileSystem[] = [];
afterEach(async () => { await Promise.all(stores.splice(0).map(fs => fs.destroy())); });

async function fixture(files: Record<string, string>) {
  const backing = createMemoryFuseFileSystem();
  stores.push(backing);
  for (const [file, content] of Object.entries(files)) {
    await mkdirFusePath(backing, file.slice(0, file.lastIndexOf("/")), { recursive: true });
    await writeFuseFile(backing, file, new TextEncoder().encode(content));
  }
  return backing;
}

function observe(backing: FuseFileSystem, after?: (method: string, path: string) => Promise<void> | void) {
  const paths = new Map<unknown, string>([[backing.root, ""]]);
  const counts: Record<string, number> = {};
  let references = 0, handles = 0;
  const fs = new Proxy(backing, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      return async (...args: unknown[]) => {
        const method = String(key);
        counts[method] = (counts[method] ?? 0) + 1;
        const path = method === "lookup"
          ? `${paths.get(args[0])}/${new TextDecoder().decode(args[1] as Uint8Array)}`
          : paths.get(args[0]) ?? "";
        const result = await Reflect.apply(value, target, args);
        if (method === "lookup") { references++; paths.set((result as FuseEntry).ino, path); }
        if (method === "forget") references -= args[1] as number;
        if (["open", "openSnapshot", "opendir"].includes(method)) handles++;
        if (["release", "releasedir"].includes(method)) handles--;
        await after?.(method, path);
        return result;
      };
    }
  });
  return { fs, counts, retained: () => ({ references, handles }) };
}

it("discovers six skills without repeatedly resolving their ancestors", async () => {
  const files = Object.fromEntries(["personal", ...["a", "b", "c", "d", "e"].map(name => `.system/${name}`)]
    .map(name => [`/.agents/skills/${name}/SKILL.md`, name]));
  const observed = observe(await fixture(files));
  const skills = await discoverSkillsAsync(["/.agents/skills"], { fs: observed.fs, cwd: "/", homeDir: "/" });
  expect(skills.map(skill => skill.content)).toEqual(["personal", ".system/a", ".system/b", ".system/c", ".system/d", ".system/e"]);
  expect(observed.counts.lookup).toBeLessThanOrEqual(20);
  expect(observed.retained()).toEqual({ references: 0, handles: 0 });
});

it.each(["/skills", "/skills/demo", "/skills/demo/SKILL.md"])(
  "reads the retained skill when %s is replaced after lookup",
  async target => {
    const backing = await fixture({ "/skills/demo/SKILL.md": "original" });
    let replaced = false;
    const observed = observe(backing, async (method, path) => {
      if (method !== "lookup" || path !== target || replaced) return;
      replaced = true;
      await renameFusePath(backing, target, `${target}-old`);
      await mkdirFusePath(backing, "/skills/demo", { recursive: true });
      await writeFuseFile(backing, "/skills/demo/SKILL.md", new TextEncoder().encode("replacement"));
    });
    expect(await discoverSkillsAsync(["/skills"], { fs: observed.fs, cwd: "/", homeDir: "/" }))
      .toEqual([{ name: "demo", file: "/skills/demo/SKILL.md", content: "original" }]);
    expect(replaced).toBe(true);
    expect(observed.retained()).toEqual({ references: 0, handles: 0 });
  }
);

it.each(["lookup", "openSnapshot", "read"])("releases retained resources after cancellation at %s", async stage => {
  const reason = new Error("cancelled");
  const controller = new AbortController();
  const observed = observe(await fixture({ "/skills/demo/SKILL.md": "original" }), (method, path) => {
    if (method === stage && path === "/skills/demo/SKILL.md") controller.abort(reason);
  });
  await expect(discoverSkillsAsync(["/skills"], { fs: observed.fs, cwd: "/", homeDir: "/", signal: controller.signal }))
    .rejects.toBe(reason);
  expect(observed.retained()).toEqual({ references: 0, handles: 0 });
});

it("falls back from unsupported snapshots and keeps the read error over cleanup errors", async () => {
  const observed = observe(await fixture({ "/skills/demo/SKILL.md": "original" }));
  const fs = new Proxy(observed.fs, {
    get(target, key) {
      if (key === "openSnapshot") return async () => { throw new FsError("ENOTSUP"); };
      return Reflect.get(target, key, target);
    }
  });
  expect((await discoverSkillsAsync(["/skills"], { fs, cwd: "/", homeDir: "/" }))[0]?.content).toBe("original");
  expect(observed.counts.open).toBe(1);
  expect(observed.retained()).toEqual({ references: 0, handles: 0 });
  const reason = new Error("read failed");
  let readFailed = false;
  const failing = new Proxy(fs, {
    get(target, key) {
      if (key === "read") return async () => { readFailed = true; throw reason; };
      if (key === "forget") return async (...args: Parameters<FuseFileSystem["forget"]>) => {
        await target.forget(...args);
        if (readFailed) throw new Error("forget failed");
      };
      if (key === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => {
        await target.release(...args);
        throw new Error("release failed");
      };
      return Reflect.get(target, key, target);
    }
  });
  await expect(discoverSkillsAsync(["/skills"], { fs: failing, cwd: "/", homeDir: "/" })).rejects.toBe(reason);
  expect(observed.retained()).toEqual({ references: 0, handles: 0 });
});

it("decodes UTF-8 across read boundaries and strips only the leading BOM", async () => {
  const content = "\uFEFF" + "a".repeat(65533) + "🌍\uFEFFend";
  const observed = observe(await fixture({ "/skills/demo/SKILL.md": content }));
  expect((await discoverSkillsAsync(["/skills"], { fs: observed.fs, cwd: "/", homeDir: "/" }))[0]?.content)
    .toBe(content.slice(1));
  expect(observed.retained()).toEqual({ references: 0, handles: 0 });
});

it.each(["unknown stream", "wrong chunk type", "oversized chunk"])("rejects %s and releases retained resources", async failure => {
  const observed = observe(await fixture({ "/skills/demo/SKILL.md": "original" }));
  const fs = new Proxy(observed.fs, {
    get(target, key) {
      if (failure === "unknown stream" && key === "fileInfo") return undefined;
      if (failure === "wrong chunk type" && key === "read") return async () => new Uint16Array(1);
      if (failure === "oversized chunk" && key === "read") return async (...args: Parameters<FuseFileSystem["read"]>) => new Uint8Array(args[3] + 1);
      return Reflect.get(target, key, target);
    }
  });
  await expect(discoverSkillsAsync(["/skills"], { fs, cwd: "/", homeDir: "/" }))
    .rejects.toMatchObject({ code: failure === "unknown stream" ? "EFBIG" : "EIO" });
  expect(observed.retained()).toEqual({ references: 0, handles: 0 });
});

it("preserves cancellation raised while releasing the final system root", async () => {
  const controller = new AbortController(), reason = new Error("cancelled during cleanup");
  let read = false;
  const observed = observe(await fixture({ "/skills/.system/demo/SKILL.md": "original" }), (method, path) => {
    if (method === "read") read = true;
    if (read && method === "forget" && path === "/skills/.system") controller.abort(reason);
  });
  await expect(discoverSkillsAsync(["/skills"], { fs: observed.fs, cwd: "/", homeDir: "/", signal: controller.signal }))
    .rejects.toBe(reason);
  expect(observed.retained()).toEqual({ references: 0, handles: 0 });
});
