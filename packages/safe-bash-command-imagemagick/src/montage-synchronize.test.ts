import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { FsError } from "@poe-code/safe-fs/contracts";

import { runMontageCli, runMontageCliSync } from "./index.js";

it.each([
  { options: [] },
  { options: ["-synchronize"] },
  { options: ["+synchronize"] },
  { options: ["-synchronize", "+synchronize"] },
  { options: ["+synchronize", "-synchronize"] },
])(`writes a complete montage contact sheet via sync: $options`, async ({ options }) => {
  const args = [...options, "xc:red", "xc:blue", "-tile", "2x1", "-geometry", "+0+0", "-depth", "8", "/sheet.ppm"];

  const files = new Map<string, Uint8Array>();
  {
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  }
  const output = files.get("/sheet.ppm")!;
  expect(Buffer.from(output).toString("hex")).toBe("50360a3220310a3235350aff00000000ff");
});

for (const mode of ["success", "failure", "absent"] as const) {
  it.each([
    { options: [], synchronize: false },
    { options: ["-synchronize"], synchronize: true },
    { options: ["+synchronize"], synchronize: false },
    { options: ["-synchronize", "+synchronize"], synchronize: false },
    { options: ["+synchronize", "-synchronize"], synchronize: true },
  ])(`retained montage honors $options with ${mode} synchronization`, async ({ options, synchronize }) => {
    const fs = createMemoryFuseFileSystem();
    const original = new TextEncoder().encode("KEEP");
    await writeFuseFile(fs, "/sheet.ppm", original);
    const open = vi.spyOn(fs, "open");
    const fsync = vi.spyOn(fs, "fsync");
    if (mode === "failure") fsync.mockRejectedValue(new FsError("EIO"));
    if (mode === "absent") delete fs.fsync;
    try {
      const result = await runMontageCli([...options, "xc:red", "xc:blue", "-tile", "2x1", "-geometry", "+0+0", "-depth", "8", "/sheet.ppm"], { filesystem: fs, cwd: "/" });
      expect(result.exitCode).toBe(synchronize && mode !== "success" ? 1 : 0);
      if (synchronize && mode === "absent") {
        expect(result.stderr).toContain("ENOTSUP");
        expect(open).not.toHaveBeenCalled();
        expect(await readFuseFile(fs, "/sheet.ppm")).toEqual(original);
      } else {
        expect(Buffer.from(await readFuseFile(fs, "/sheet.ppm")).toString("hex")).toBe("50360a3220310a3235350aff00000000ff");
        if (synchronize) {
          expect(open).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ synchronization: "all" }));
          expect(fsync).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.anything(), false, expect.anything());
          if (mode === "failure") expect(result.stderr).toContain("EIO");
        } else expect(fsync).not.toHaveBeenCalled();
      }
    } finally { await fs.destroy(); }
  });
}

it("admits synchronization before creating output and synchronizes every montage page", async () => {
  const fs = createMemoryFuseFileSystem();
  const create = vi.spyOn(fs, "create"), fsync = vi.spyOn(fs, "fsync");
  try {
    const result = await runMontageCli(["xc:red", "xc:blue", "-synchronize", "+adjoin", "-tile", "1x1", "-geometry", "+0+0", "-depth", "8", "/page.ppm"], { filesystem: fs, cwd: "/" });
    expect(result.exitCode).toBe(0);
    expect(create).toHaveBeenCalledTimes(2);
    for (const call of create.mock.calls) expect(call[2]).toMatchObject({ synchronization: "all" });
    expect(fsync).toHaveBeenCalledTimes(2);
    expect(Buffer.from(await readFuseFile(fs, "/page-0.ppm")).toString("hex")).toBe("50360a3120310a3235350aff0000");
    expect(Buffer.from(await readFuseFile(fs, "/page-1.ppm")).toString("hex")).toBe("50360a3120310a3235350a0000ff");
  } finally { await fs.destroy(); }
});

it("refuses unsupported synchronization before creating a destination", async () => {
  const fs = createMemoryFuseFileSystem();
  delete fs.fsync;
  const create = vi.spyOn(fs, "create");
  try {
    const result = await runMontageCli(["-synchronize", "xc:red", "-geometry", "+0+0", "/new.ppm"], { filesystem: fs, cwd: "/" });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("ENOTSUP");
    expect(create).not.toHaveBeenCalled();
    await expect(readFuseFile(fs, "/new.ppm")).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await fs.destroy(); }
});

it("synchronizes info output and keeps stdout independent of filesystem synchronization", async () => {
  const fs = createMemoryFuseFileSystem();
  const fsync = vi.spyOn(fs, "fsync");
  try {
    const args = ["-synchronize", "xc:red", "-geometry", "+0+0", "-format", "%wx%h"];
    expect((await runMontageCli([...args, "info:/size"], { filesystem: fs, cwd: "/" })).exitCode).toBe(0);
    expect(new TextDecoder().decode(await readFuseFile(fs, "/size"))).toBe("1x1");
    expect(fsync).toHaveBeenCalledTimes(1);
    delete fs.fsync;
    expect(await runMontageCli([...args, "info:"], { filesystem: fs, cwd: "/" })).toMatchObject({ exitCode: 0, stdout: "1x1", stderr: "" });
  } finally { await fs.destroy(); }
});
