import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-platform/safe-fs/core";
import { Shell } from "@poe-platform/safe-bash/shell";
import { expect, it } from "vitest";
import { S, defineCommand, defineGroup } from "./index.js";
import { toolcraftCommands } from "./safe-bash.js";

it("journals a settled receipt and removes its lock after cancellation in the invocation filesystem", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/project");
  await writeFuseFile(fs, "/project/manifest.json", new TextEncoder().encode("pending"));
  let enter!: () => void, settle!: (value: string) => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const receipt = new Promise<string>(resolve => { settle = resolve; });
  const controller = new AbortController(), cancelled = new Error("cancelled");
  let finalizationError: unknown;
  const root = defineGroup({ name: "journal", children: [defineCommand({ name: "save", params: S.Object({}), async handler({ fs }) {
    await fs.writeFile("manifest.lock", "", { flag: "wx" });
    enter();
    const saved = await receipt;
    try {
      await expect(fs.writeFile("ordinary", "must reject")).rejects.toBe(cancelled);
      await fs.finalize!(async finalizing => {
        await finalizing.writeFile("manifest.next", saved, { flag: "wx" });
        await finalizing.rename("manifest.next", "manifest.json");
        await finalizing.unlink("manifest.lock");
      });
    } catch (error) { finalizationError = error; throw error; }
  } })] });
  const shell = new Shell({ fs, cwd: "/project", env: {} }).use(toolcraftCommands(root));
  try {
    const running = shell.exec("journal save", { signal: controller.signal });
    let finished = false;
    const outcome = running.catch(error => error).then(result => { finished = true; return result; });
    await entered;
    controller.abort(cancelled);
    await new Promise(resolve => setImmediate(resolve));
    expect(finished).toBe(false);
    settle("received-canvas-id");
    expect(await outcome).toBe(cancelled);
    expect(finalizationError).toBeUndefined();
    expect(new TextDecoder().decode(await readFuseFile(fs, "/project/manifest.json"))).toBe("received-canvas-id");
    await expect(statFusePath(fs, "/project/manifest.lock")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(statFusePath(fs, "/project/ordinary")).rejects.toMatchObject({ code: "ENOENT" });
  } finally { settle("unused"); await shell.dispose(); await fs.destroy(); }
});
