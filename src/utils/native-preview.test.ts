import { describe, expect, it, vi } from "vitest";
import { createFs, readText } from "../../tests/helpers/config-filesystem.js";
import { mkdirFusePath, writeFuseFile, renameFusePath, removeFusePath, symlinkFusePath, readlinkFusePath, statFusePath, resolveFusePath } from "@poe-code/safe-fs/runtime-core";
import { createDryRunFileSystem, DryRunRecorder, formatDryRunOperations } from "./dry-run.js";

describe("native preview storage", () => {
  it("removes and lists copied directories without resurrecting deleted entries", async ({ onTestFinished }) => {
    const base = await createFs({ "/repo/old/file": "keep", "/repo/stay": "stay" });
    const recorder = new DryRunRecorder(), fs = createDryRunFileSystem({ ...base }, recorder);
    onTestFinished(() => fs.destroy());
    await removeFusePath(fs, "/repo/old", { recursive: true });
    await expect(statFusePath(fs, "/repo/old/file")).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readText(base, "/repo/old/file")).toBe("keep");
    expect(await readText(fs, "/repo/stay")).toBe("stay");
  });

  it("previews config updates over an external backend without atomic inspection", async ({ onTestFinished }) => {
    const base = await createFs({ "/home/test/config.json": '{"existing":1}' });
    const recorder = new DryRunRecorder();
    // A native/external backend has no in-process atomic inspection capability.
    const fs = createDryRunFileSystem({ ...base }, recorder);
    onTestFinished(() => fs.destroy());
    await mkdirFusePath(fs, "/home/test/new", { recursive: true });
    await writeFuseFile(fs, "/home/test/staged", new TextEncoder().encode('{"existing":1,"added":2}'), { flag: "wx" });
    await renameFusePath(fs, "/home/test/staged", "/home/test/config.json");
    expect(await readText(fs, "/home/test/config.json")).toBe('{"existing":1,"added":2}');
    expect(await readText(base, "/home/test/config.json")).toBe('{"existing":1}');
    await expect(statFusePath(base, "/home/test/new")).rejects.toMatchObject({ code: "ENOENT" });
    expect(recorder.drain()).toContainEqual({ type: "writeFile", path: "/home/test/config.json", previousContent: '{"existing":1}', nextContent: '{"existing":1,"added":2}' });
  });

  it("keeps the baseline when native create truncates an existing entry", async ({ onTestFinished }) => {
    const base = await createFs({ "/config": "old" });
    const recorder = new DryRunRecorder(), fs = createDryRunFileSystem(base, recorder);
    onTestFinished(() => fs.destroy());
    const entry = await fs.create!(fs.root, new TextEncoder().encode("config"), { flag: "w" });
    await fs.write!(entry.ino, entry.fh, 0n, new TextEncoder().encode("new"));
    await fs.release(entry.ino, entry.fh);
    await fs.forget(entry.ino, 1);
    expect(recorder.drain()).toEqual([{ type: "writeFile", path: "/config", previousContent: "old", nextContent: "new" }]);
  });
  it("allows private staging and records native publication only after it succeeds", async ({ onTestFinished }) => {
    const base = await createFs();
    const recorder = new DryRunRecorder(), fs = createDryRunFileSystem(base, recorder);
    onTestFinished(() => fs.destroy());
    const privateFile = await fs.createAnonymous!(fs.root, 0o600);
    await fs.write!(privateFile.ino, privateFile.fh, 0n, new TextEncoder().encode("private"));
    await fs.release(privateFile.ino, privateFile.fh);
    await fs.forget(privateFile.ino, 1);
    expect(recorder.drain()).toEqual([]);
    const name = new TextEncoder().encode("config");
    const published = await fs.publish!(fs.root, name, (async function* () { yield new TextEncoder().encode("new"); })(), { expected: null });
    await fs.forget(published.ino, 1);
    expect(recorder.drain()).toEqual([{ type: "writeFile", path: "/config", previousContent: null, nextContent: "new" }]);
    await expect(fs.publish!(fs.root, name, (async function* () { yield new TextEncoder().encode("conflict"); })(), { expected: null })).rejects.toMatchObject({ code: "EEXIST" });
    expect(recorder.drain()).toEqual([]);
    await expect(statFusePath(base, "/config")).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("tracks retained file writes after their directory is renamed", async ({ onTestFinished }) => {
    const base = await createFs({ "/repo/old/file": "old" });
    const recorder = new DryRunRecorder(), fs = createDryRunFileSystem(base, recorder);
    onTestFinished(() => fs.destroy());
    const entry = await resolveFusePath(fs, "/repo/old/file");
    const fh = await fs.open(entry.ino, { access: "readwrite" });
    await renameFusePath(fs, "/repo/old", "/repo/new");
    await fs.write!(entry.ino, fh, 0n, new TextEncoder().encode("new"));
    await fs.release(entry.ino, fh);
    await entry.forget();
    expect(recorder.drain()).toContainEqual({ type: "writeFile", path: "/repo/new/file", previousContent: "old", nextContent: "new" });
  });
  it("records native symlink publication and preserves cancellation", async ({ onTestFinished }) => {
    const base = await createFs();
    const recorder = new DryRunRecorder(), fs = createDryRunFileSystem(base, recorder);
    onTestFinished(() => fs.destroy());
    const bytes = new TextEncoder();
    const entry = await fs.publishSymlink!(fs.root, bytes.encode("link"), bytes.encode("target"), { expected: null });
    await fs.forget(entry.ino, 1);
    expect(recorder.drain()).toEqual([{ type: "symlink", path: "/link", target: "target" }]);
    const failure = new Error("cancelled");
    await expect(fs.publish!(fs.root, bytes.encode("file"), (async function* () {})(), { expected: null, signal: AbortSignal.abort(failure) })).rejects.toBe(failure);
    expect(recorder.drain()).toEqual([]);
  });
  it("does not inspect the base for an already cancelled publication", async ({ onTestFinished }) => {
    const base = await createFs({ "/config": "secret" });
    const lookup = vi.spyOn(base, "lookup");
    const recorder = new DryRunRecorder(), fs = createDryRunFileSystem(base, recorder);
    onTestFinished(() => fs.destroy());
    const failure = new Error("cancelled");
    await expect(fs.publish!(fs.root, new TextEncoder().encode("config"), (async function* () {})(), { expected: null, signal: AbortSignal.abort(failure) })).rejects.toBe(failure);
    expect(lookup).not.toHaveBeenCalled();
    expect(recorder.drain()).toEqual([]);
  });
  it("isolates native mutations and folds staged writes into the destination diff", async ({ onTestFinished }) => {
    const base = await createFs({ "/repo/config.json": '{"model":"old"}' });
    const recorder = new DryRunRecorder(), fs = createDryRunFileSystem(base, recorder);
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/repo/staged", new TextEncoder().encode('{"model":"new"}'));
    await renameFusePath(fs, "/repo/staged", "/repo/config.json");
    expect(await readText(fs, "/repo/config.json")).toBe('{"model":"new"}');
    expect(await readText(base, "/repo/config.json")).toBe('{"model":"old"}');
    expect(recorder.drain()).toEqual([{ type: "writeFile", path: "/repo/config.json", previousContent: '{"model":"old"}', nextContent: '{"model":"new"}' }]);
  });
  it("previews new directories, symlinks and removals without changing the host", async ({ onTestFinished }) => {
    const base = await createFs({ "/repo/old": "old" });
    const recorder = new DryRunRecorder(), fs = createDryRunFileSystem(base, recorder);
    onTestFinished(() => fs.destroy());
    await mkdirFusePath(fs, "/repo/new", { recursive: true });
    await symlinkFusePath(fs, "../old", "/repo/new/link");
    expect(await readlinkFusePath(fs, "/repo/new/link")).toBe("../old");
    await removeFusePath(fs, "/repo/old");
    expect(await readText(base, "/repo/old")).toBe("old");
    await expect(statFusePath(base, "/repo/new")).rejects.toMatchObject({ code: "ENOENT" });
    expect(recorder.drain().map(op => op.type)).toEqual(["mkdir", "symlink", "unlink"]);
  });
  it("keeps the original-to-final diff across multiple writes and redacts secrets", async ({ onTestFinished }) => {
    const base = await createFs({ "/repo/config.json": '{"model":"old"}' });
    const recorder = new DryRunRecorder(), fs = createDryRunFileSystem(base, recorder);
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/repo/config.json", new TextEncoder().encode('{"model":"intermediate"}'));
    await writeFuseFile(fs, "/repo/config.json", new TextEncoder().encode('{"model":"final","apiKey":"sk-poe-secret"}'));
    const output = formatDryRunOperations(recorder.drain()).join("\n");
    expect(output).toContain('"old"');
    expect(output).toContain('"final"');
    expect(output).not.toContain('"intermediate"');
    expect(output).not.toContain("sk-poe-secret");
    expect(output).toContain("<redacted>");
  });
  it("closes preview acquisitions while borrowing the base filesystem", async () => {
    const base = await createFs({ "/repo/file": "data" }), destroy = vi.spyOn(base, "destroy");
    const fs = createDryRunFileSystem(base, new DryRunRecorder());
    await readText(fs, "/repo/file");
    await fs.destroy();
    await fs.destroy();
    expect(destroy).not.toHaveBeenCalled();
    expect(await readText(base, "/repo/file")).toBe("data");
    await expect(readText(fs, "/repo/file")).rejects.toThrow();
  });
});
