import { onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { createNodeFsBridge } from "@poe-code/safe-fs/node";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import {
  mkdirFusePath,
  writeFuseFile,
  readFuseFile,
  readFuseDirectory,
  posixPath
} from "@poe-code/safe-fs/runtime-core";

export let core: FuseFileSystem;
export let nodeFs: ReturnType<typeof createNodeFsBridge>;

export async function resetFs(cwd: string, homeDir: string): Promise<void> {
  core = createMemoryFuseFileSystem();
  const destroy = core.destroy.bind(core);
  // CLI invocations open independent hosts; tests share one native backing store.
  // Retire that store only after the test has inspected the resulting files.
  vi.spyOn(core, "destroy").mockResolvedValue();
  onTestFinished(destroy);
  const bridge = createNodeFsBridge(core, { cwd, root: "/" });
  nodeFs = Object.fromEntries(
    [
      "access",
      "appendFile",
      "chmod",
      "copyFile",
      "cp",
      "link",
      "lstat",
      "mkdir",
      "mkdtemp",
      "readFile",
      "readdir",
      "readlink",
      "realpath",
      "unlink",
      "rename",
      "rm",
      "rmdir",
      "stat",
      "symlink",
      "truncate",
      "utimes",
      "writeFile"
    ].map((name) => [name, bridge[name as keyof typeof bridge].bind(bridge)])
  ) as typeof nodeFs;
  await mkdirFusePath(core, cwd, { recursive: true });
  await mkdirFusePath(core, homeDir, { recursive: true });
}

export async function seedFs(files: Record<string, string | null>): Promise<void> {
  for (const [name, content] of Object.entries(files)) {
    await mkdirFusePath(core, content === null ? name : posixPath.dirname(name), {
      recursive: true
    });
    if (content !== null) await writeFuseFile(core, name, new TextEncoder().encode(content));
  }
}

export async function snapshot(directory = "/", fs = core): Promise<Record<string, string | null>> {
  const result: Record<string, string | null> = {};
  for (const entry of await readFuseDirectory(fs, directory)) {
    const name = posixPath.join(directory, new TextDecoder().decode(entry.name));
    if (entry.type === "directory") {
      result[name] = null;
      Object.assign(result, await snapshot(name, fs));
    } else {
      result[name] = new TextDecoder().decode(await readFuseFile(fs, name));
    }
  }
  return result;
}
