import { describe, expect, it, vi } from "vitest";
import { createFs, readText } from "../../packages/config-mutations/testing/native.js";
import { mkdirFusePath, writeFuseFile, renameFusePath, removeFusePath, symlinkFusePath, readlinkFusePath, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { createDryRunFileSystem, DryRunRecorder, formatDryRunOperations } from "./dry-run.js";

describe("native preview storage", () => {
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
