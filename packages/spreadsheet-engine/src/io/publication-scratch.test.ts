import { readFile } from "node:fs/promises";
import { expect, test, vi } from "vitest";
import { createMemoryFuseFileSystem, createMountFuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, renameFusePath, symlinkFusePath, readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readXlsx } from "@poe-code/xlsx-ast";
import { csvFormat } from "@poe-code/spreadsheet-format-csv";
import type { CapabilityContext, Cleanup } from "../contracts.js";
import { createEngine } from "../engine.js";
import { createVfsOutput } from "./publication.js";

const bytes = (value: string) => new TextEncoder().encode(value);

function mounted() {
  const root = createMemoryFuseFileSystem(), scratch = createMemoryFuseFileSystem();
  delete root.createAnonymous;
  const create = scratch.createAnonymous!;
  const opened = vi.spyOn(scratch, "createAnonymous"), released = vi.spyOn(scratch, "release");
  const published = vi.spyOn(root, "publish");
  const fs = createMountFuseFileSystem([
    { path: "/", core: root, readOnly: false },
    { path: "/scratch", core: scratch, readOnly: false }
  ]);
  return { root, scratch, fs, opened, released, published, create };
}

for (const existing of [false, true]) test(`XLSX conversion stages in TMPDIR and publishes at the destination (overwrite=${existing})`, async () => {
  const { root, scratch, fs, opened, released, published } = mounted();
  const input = await readFile(new URL("../../../safe-bash-command-soffice/src/fixtures/numbers-small.xlsx", import.meta.url));
  const expected = bytes("Angle\n99\n100\n101\n719\n");
  await writeFuseFile(root, "/input.xlsx", input);
  if (existing) await writeFuseFile(root, "/output.csv", bytes("sentinel"), { mode: 0o640 });
  const revision = existing ? (await statFusePath(root, "/output.csv")).revision : null;
  const engine = createEngine({
    codecs: [{ id: "xlsx", description: "XLSX", extensions: ["xlsx"], read: readXlsx }],
    formats: [csvFormat],
    environment: { cwd: "/", env: { TMPDIR: "/scratch" }, locale: "C", timezone: "UTC", umask: 0o027 },
    filesystem: {
      async read(uri) { return [await readFuseFile(fs, uri)]; },
      async write() { throw new Error("output must use atomic publication"); },
      openOutput: createVfsOutput(fs)
    }
  });
  try {
    const result = await engine.convert({ input: { kind: "resource", uri: "/input.xlsx" },
      destination: { kind: "resource", uri: "/output.csv" }, importType: "xlsx" }, { signal: new AbortController().signal });
    expect(result.exitCode).toBe(0);
    expect(await readFuseFile(root, "/output.csv")).toEqual(expected);
    expect(await readFuseFile(root, "/input.xlsx")).toEqual(new Uint8Array(input));
    expect(published).toHaveBeenCalledOnce();
    expect(published.mock.calls[0]![3]).toMatchObject({ expected: revision, mode: 0o640 });
    expect(opened).toHaveBeenCalledOnce();
    expect(released).toHaveBeenCalledOnce();
    const retained = await opened.mock.results[0]!.value;
    await expect(scratch.read(retained.ino, retained.fh, 0n, 1)).rejects.toMatchObject({ code: "EBADF" });
    expect(await readFuseDirectory(scratch, "/")).toEqual([]);
  } finally { await engine.dispose(); await fs.destroy(); await root.destroy(); await scratch.destroy(); }
});

for (const outcome of ["success", "failure", "cancel", "quota", "revision", "publish", "write"] as const)
  test(`streamed conversion retires TMPDIR scratch after ${outcome}`, async () => {
    const { root, scratch, fs, opened, released, published } = mounted();
    await writeFuseFile(root, "/output.csv", bytes("sentinel"));
    const controller = new AbortController(), reason = { conversionStopped: true };
    const write = scratch.write!;
    vi.spyOn(scratch, "write").mockImplementation((ino, fh, offset, data, options) => {
      if (outcome === "write") throw reason;
      return write(ino, fh, offset, data.subarray(0, 2), options);
    });
    if (outcome === "publish") published.mockRejectedValue(reason);
    const engine = createEngine({
      codecs: [{ id: "stream", description: "Stream", extensions: ["csv"],
        async read() { return { sheets: [{ id: "s", name: "Sheet", cells: [] }] }; },
        async *writeStream() {
          yield bytes("first");
          if (outcome === "failure") throw reason;
          if (outcome === "cancel") controller.abort(reason);
          if (outcome === "revision") await writeFuseFile(root, "/output.csv", bytes("concurrent"));
          yield bytes(" second");
        }
      }],
      environment: { cwd: "/", env: { TMPDIR: "scratch", PWD: "/wrong" }, locale: "C", timezone: "UTC" },
      limits: { outputBytes: outcome === "quota" ? 5 : 100 },
      filesystem: {
        async read() { return []; },
        async write() { throw new Error("output must use atomic publication"); },
        openOutput: createVfsOutput(fs)
      }
    });
    try {
      const result = engine.convert({ input: { kind: "stream", source: [] }, importType: "stream",
        destination: { kind: "resource", uri: "/output.csv" } }, { signal: controller.signal });
      if (outcome === "success") expect((await result).exitCode).toBe(0);
      else if (outcome === "quota") await expect(result).rejects.toMatchObject({ code: "resource-limit" });
      else if (outcome === "revision") await expect(result).rejects.toMatchObject({ code: "EAGAIN" });
      else await expect(result).rejects.toBe(reason);
      expect(await readFuseFile(root, "/output.csv")).toEqual(bytes(
        outcome === "success" ? "first second" : outcome === "revision" ? "concurrent" : "sentinel"));
      expect(published).toHaveBeenCalledTimes(["success", "revision", "publish"].includes(outcome) ? 1 : 0);
      expect(opened).toHaveBeenCalledOnce();
      expect(released).toHaveBeenCalledOnce();
      const retained = await opened.mock.results[0]!.value;
      await expect(scratch.read(retained.ino, retained.fh, 0n, 1)).rejects.toMatchObject({ code: "EBADF" });
      expect(await readFuseDirectory(scratch, "/")).toEqual([]);
    } finally { await engine.dispose(); await fs.destroy(); await root.destroy(); await scratch.destroy(); }
  });

for (const guard of ["none", "symlink", "ancestry", "cancel-acquisition"] as const)
  test(`cwd scratch fallback preserves destination ${guard} guards`, async () => {
    const { root, scratch, fs, opened, released, create } = mounted();
    await mkdirFusePath(root, "/dir");
    await writeFuseFile(root, "/dir/output.csv", bytes("sentinel"));
    await symlinkFusePath(root, "dir/output.csv", "/alias.csv");
    const controller = new AbortController(), reason = { acquisitionCancelled: true };
    const cleanups: Cleanup[] = [];
    const context: CapabilityContext = {
      signal: controller.signal, own(cleanup) { cleanups.push(cleanup); },
      environment: { cwd: "/scratch", env: { PWD: "/wrong" }, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 100, outputBytes: 100, cells: 10, sheets: 2, operations: 20,
        outputSymlinks: guard === "symlink" ? 0 : 1 }
    };
    if (guard === "cancel-acquisition") {
      opened.mockImplementation(async (...args) => {
        const retained = await create(...args);
        controller.abort(reason);
        return retained;
      });
    }
    try {
      const opening = createVfsOutput(fs)("/alias.csv", context);
      if (guard === "symlink") await expect(opening).rejects.toMatchObject({ code: "resource-limit" });
      else if (guard === "cancel-acquisition") await expect(opening).rejects.toBe(reason);
      else {
        const output = await opening;
        await output.write(bytes("new"));
        if (guard === "ancestry") {
          await renameFusePath(root, "/dir", "/moved");
          await expect(output.close()).rejects.toMatchObject({ code: "EAGAIN" });
        } else await output.close();
      }
      for (const cleanup of cleanups) await cleanup();
      expect(opened).toHaveBeenCalledTimes(guard === "symlink" ? 0 : 1);
      expect(released).toHaveBeenCalledTimes(guard === "symlink" ? 0 : 1);
      expect(await readFuseFile(root, guard === "ancestry" ? "/moved/output.csv" : "/dir/output.csv"))
        .toEqual(bytes(guard === "none" ? "new" : "sentinel"));
      expect(await readFuseDirectory(scratch, "/")).toEqual([]);
    } finally { await fs.destroy(); await root.destroy(); await scratch.destroy(); }
  });
