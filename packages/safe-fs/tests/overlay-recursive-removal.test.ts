import { expect, it, onTestFinished, vi } from "vitest";
import { FsError } from "../src/contracts/errors.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { mkdirFusePath, removeFusePath } from "../src/fs/fuse-path-mutations.js";
import { readFuseDirectory, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";

function fixture() {
  const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ upper, lower });
  onTestFinished(async () => { await fs.destroy(); await lower.destroy(); await upper.destroy(); });
  return { fs, upper, lower };
}

it.each([1024, 4096])("recursive overlay removal visits linear backing entries for %i lower files", async count => {
  const { fs, lower } = fixture();
  await mkdirFusePath(lower, "/d");
  for (let index = 0; index < count; index++) await writeFuseFile(lower, `/d/f${index}`, new Uint8Array());
  let entries = 0, calls = 0;
  const readdir = lower.readdir.bind(lower);
  const reads = vi.spyOn(lower, "readdir").mockImplementation(async (...args) => {
    const page = await readdir(...args);
    if (args[3] > 0) { entries += page.entries.length; calls++; }
    return page;
  });
  await removeFusePath(fs, "/d", { recursive: true });
  reads.mockRestore();
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
  expect(await readFuseDirectory(lower, "/d")).toHaveLength(count);
  expect(entries).toBeLessThanOrEqual(count * 4);
  expect(calls).toBeLessThanOrEqual(count / 8);
});

it.each(["upper", "mixed"])("recursive overlay removal drains %s pages and nested directories without skipping children", async layer => {
  const { fs, upper, lower } = fixture();
  await mkdirFusePath(upper, "/d/sub", { recursive: true });
  if (layer === "mixed") await mkdirFusePath(lower, "/d/sub", { recursive: true });
  for (let index = 0; index < 140; index++) {
    await writeFuseFile(upper, `/d/u${index}`, new Uint8Array());
    await writeFuseFile(upper, `/d/sub/f${index}`, new Uint8Array());
    if (layer === "mixed") {
      await writeFuseFile(lower, `/d/l${index}`, new Uint8Array());
      await writeFuseFile(lower, `/d/sub/f${index}`, new Uint8Array());
    }
  }
  if (layer === "mixed") await removeFusePath(fs, "/d/l0");
  const unlinks = vi.spyOn(upper, "unlink"), reads = vi.spyOn(lower, "readdir");
  await removeFusePath(fs, "/d", { recursive: true });
  const contexts = new Set([
    ...unlinks.mock.calls.map(call => call[2]?.removal),
    ...reads.mock.calls.map(call => call[4]?.removal),
  ]);
  expect(contexts.size).toBe(1);
  expect([...contexts][0]).toMatchObject({ active: false });
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
  expect(await readFuseDirectory(upper, "/")).toEqual([]);
  if (layer === "mixed") {
    expect(await readFuseDirectory(lower, "/d")).toHaveLength(141);
    expect(await readFuseDirectory(lower, "/d/sub")).toHaveLength(140);
  }
});

it.each(["abort", "permission", "lower mutation"])("recursive removal preserves %s refusal and releases backing handles", async failure => {
  const { fs, upper, lower } = fixture();
  await mkdirFusePath(lower, "/d");
  for (let index = 0; index < 140; index++) await writeFuseFile(lower, `/d/f${index}`, new Uint8Array());
  const controller = new AbortController(), reason = new Error("cancel removal");
  const opened = [vi.spyOn(upper, "opendir"), vi.spyOn(lower, "opendir")];
  const closed = [vi.spyOn(upper, "releasedir"), vi.spyOn(lower, "releasedir")];
  const readdir = lower.readdir.bind(lower);
  const reads = vi.spyOn(lower, "readdir").mockImplementation(async (...args) => {
    if (args[2] !== 0n && args[3] > 0) {
      if (failure === "abort") controller.abort(reason);
      else if (failure === "permission") throw new FsError("EACCES");
      else await writeFuseFile(lower, "/d/new", new Uint8Array());
    }
    return readdir(...args);
  });
  const removal = removeFusePath(fs, "/d", { recursive: true, signal: controller.signal });
  if (failure === "abort") await expect(removal).rejects.toBe(reason);
  else await expect(removal).rejects.toMatchObject({ code: failure === "permission" ? "EACCES" : "EAGAIN" });
  reads.mockRestore();
  for (let index = 0; index < opened.length; index++)
    expect(closed[index]!.mock.calls.length).toBe(opened[index]!.mock.calls.length);
  expect((await statFusePath(fs, "/d")).type).toBe("directory");
  expect(await readFuseDirectory(fs, "/d")).not.toHaveLength(0);
  await removeFusePath(fs, "/d", { recursive: true });
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it.each(["upper", "lower"])("recursive removal rechecks a late %s child before publishing the parent whiteout", async layer => {
  const { fs, upper, lower } = fixture();
  await mkdirFusePath(upper, "/d");
  await mkdirFusePath(lower, "/d");
  for (let index = 0; index < 140; index++) await writeFuseFile(lower, `/d/f${index}`, new Uint8Array());
  const readdir = lower.readdir.bind(lower);
  const reads = vi.spyOn(lower, "readdir").mockImplementation(async (...args) => {
    const page = await readdir(...args);
    if (args[3] === 64 && args[2] !== 0n && page.eof)
      await writeFuseFile(layer === "upper" ? fs : lower, "/d/new", new Uint8Array());
    return page;
  });
  await expect(removeFusePath(fs, "/d", { recursive: true })).rejects.toMatchObject({ code: "ENOTEMPTY" });
  reads.mockRestore();
  expect((await readFuseDirectory(fs, "/d")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["new"]);
});

it("recursive removal leaves remaining children visible when whiteout storage is exhausted", async () => {
  const { fs, lower } = fixture();
  const name = new TextEncoder().encode("d".repeat(250));
  let parent = lower.root;
  for (let index = 0; index < 100; index++) {
    const child = await lower.mkdir!(parent, name, 0o755);
    if (parent !== lower.root) await lower.forget(parent, 1);
    parent = child.ino;
  }
  await mkdirFusePath(lower, "/tree", { root: parent });
  for (let index = 0; index < 700; index++)
    await writeFuseFile(lower, `/tree/f${index}`, new Uint8Array(), { root: parent });
  let root = fs.root;
  for (let index = 0; index < 100; index++) {
    const child = await fs.lookup(root, name);
    if (root !== fs.root) await fs.forget(root, 1);
    root = child.ino;
  }
  try {
    await expect(removeFusePath(fs, "/tree", { root, recursive: true })).rejects.toMatchObject({ code: "ENOSPC" });
    const remaining = await readFuseDirectory(fs, "/tree", { root });
    expect(remaining.length).toBeGreaterThan(0);
    expect(remaining.length).toBeLessThan(700);
    expect(await readFuseDirectory(lower, "/tree", { root: parent })).toHaveLength(700);
  } finally { await fs.forget(root, 1); await lower.forget(parent, 1); }
});
