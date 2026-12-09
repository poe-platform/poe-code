import { mkdirFusePath, setattrFusePath } from '../src/fs/fuse-path-mutations.js';
import { writeFuseFile, readFuseFile, readFuseDirectory, statFusePath } from '../src/fs/fuse-runtime.js';
import { expect, test, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/index.js";
import { Shell } from "../../safe-bash/src/core.js";
import { zipCommands } from "safe-bash-command-zip";
import { unzipCommands } from "safe-bash-command-unzip";
import { applyPatchCommands } from "safe-bash-command-apply-patch";

test("caller-backed ZIP creation and update preserve binary members", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  const first = Uint8Array.of(137, 80, 78, 71, 0, 255);
  const second = Uint8Array.of(0, 254, 128, 10);
  await writeFuseFile(fs, "/work/a.png", first);
  await writeFuseFile(fs, "/work/b.png", second);
  const shell = new Shell({ fs: fs }).use(zipCommands()).use(unzipCommands()).use(applyPatchCommands());
  try {
    const created = await shell.exec("cd /work && zip -j /work/archive.zip *.png");
    expect(created.exitCode, created.stderr).toBe(0);
    await writeFuseFile(fs, "/work/a.png", second);
    const updated = await shell.exec("cd /work && zip -j /work/archive.zip a.png");
    expect(updated.exitCode, updated.stderr).toBe(0);
    for (const name of ["a.png", "b.png"]) {
      const result = await shell.exec(`unzip -p /work/archive.zip ${name} > /extracted`);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(await readFuseFile(fs, "/extracted")).toEqual(second);
    }
    expect((await readFuseDirectory(fs, "/work")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["a.png", "archive.zip", "b.png"]);
  } finally { await shell.dispose(); }
});

test("caller-backed apply_patch updates conditional targets", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/target", new TextEncoder().encode("old\n"));
  await setattrFusePath(fs, "/target", {mode: 0o751});
  const before = await statFusePath(fs, "/target", { followFinal: false });
  const shell = new Shell({ fs: fs }).use(zipCommands()).use(unzipCommands()).use(applyPatchCommands());
  try {
    const result = await shell.exec("apply_patch", { stdin: "*** Begin Patch\n*** Update File: /target\n@@\n-old\n+new★\n*** End Patch\n" });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(await readFuseFile(fs, "/target")).toEqual(new TextEncoder().encode("new★\n"));
    expect(await statFusePath(fs, "/target", { followFinal: false })).toMatchObject({ ino: before.ino, mode: before.mode });
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["target"]);
  } finally { await shell.dispose(); }
});

for (const command of ["zip", "apply_patch"] as const) test(`caller-backed ${command} preserves targets on publication failure`, async () => {
  const fs = createMemoryFuseFileSystem();
  const core = fs;
  await writeFuseFile(fs, "/target", new TextEncoder().encode("old\n"));
  const shell = new Shell({ fs: fs }).use(zipCommands()).use(applyPatchCommands());
  const publish = vi.spyOn(core, "publish").mockRejectedValue(new Error("publication failed"));
  try {
    const result = await shell.exec(command === "zip" ? "zip /archive.zip /target" : "apply_patch", {
      stdin: "*** Begin Patch\n*** Update File: /target\n@@\n-old\n+new\n*** End Patch\n",
    });
    expect(result.exitCode).not.toBe(0);
    expect(publish).toHaveBeenCalled();
    expect(await readFuseFile(fs, "/target")).toEqual(new TextEncoder().encode("old\n"));
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["target"]);
  } finally { publish.mockRestore(); await shell.dispose(); }
});

for (const failure of ["conflict", "limit", "cancel"] as const) test(`caller apply_patch rejects ${failure} without replacing bytes`, async () => {
  const fs = createMemoryFuseFileSystem();
  const core = fs;
  await writeFuseFile(fs, "/target", new TextEncoder().encode("old\n"));
  const controller = new AbortController();
  const write = core.publish!.bind(core);
  const intercepted = vi.spyOn(core, "publish").mockImplementation(async (...args) => {
    if (failure === "conflict") await writeFuseFile(fs, "/target", new TextEncoder().encode("foreign\n"));
    if (failure === "cancel") controller.abort(new Error("cancelled"));
    return write(...args);
  });
  const shell = new Shell({ fs: fs }).use(applyPatchCommands({ limits: { maxFileBytes: failure === "limit" ? 4 : 1024 } }));
  try {
    const result = await shell.exec("apply_patch", { signal: controller.signal,
      stdin: "*** Begin Patch\n*** Update File: /target\n@@\n-old\n+replacement\n*** End Patch\n",
    }).catch(() => ({ exitCode: 1 }));
    expect(result.exitCode).not.toBe(0);
    if (failure === "limit") expect(intercepted).not.toHaveBeenCalled();
    else expect(intercepted).toHaveBeenCalledOnce();
    expect(await readFuseFile(fs, "/target")).toEqual(new TextEncoder().encode(failure === "conflict" ? "foreign\n" : "old\n"));
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["target"]);
  } finally { intercepted.mockRestore(); await shell.dispose(); }
});
