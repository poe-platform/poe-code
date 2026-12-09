import { native } from "./native.js";
import type { FuseFileSystem, ResolvedFusePath } from "@poe-code/safe-fs/contracts";
import { mkdirFusePath, resolveFusePath, rootFuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import path from "node:path";
import { createHash } from "node:crypto";
import { openDefaultFileSystem } from "./default-filesystem.js";
import { assertContainedPath } from "./path-boundary.js";

export interface ResolveRunLogDirOptions {
  planPath: string;
  runner: string;
  homeDir: string;
}

export function resolveRunLogDir(options: ResolveRunLogDirOptions): string {
  const slug = slugifyPlanPath(options.planPath);
  const logRoot = path.join(options.homeDir, ".poe-code", "logs");
  const runLogDir = path.join(logRoot, options.runner, slug);
  assertContainedPath(logRoot, runLogDir, "Runner must remain within the log root");
  return runLogDir;
}

export async function ensureSafeRunLogDir(
  options: ResolveRunLogDirOptions & { fs?: FuseFileSystem }
): Promise<string> {
  const stateDir = path.join(options.homeDir, ".poe-code");
  const runLogDir = resolveRunLogDir(options);
  const fs = options.fs ?? (await openDefaultFileSystem("/"));
  let root: ResolvedFusePath | undefined;
  let failed = false;
  try {
    await mkdirFusePath(fs, stateDir, { recursive: true });
    root = await resolveFusePath(fs, stateDir);
    await mkdirFusePath(rootFuseFileSystem(fs, root), "/" + path.relative(stateDir, runLogDir), {
      recursive: true
    });
    return runLogDir;
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    const cleanup: PromiseSettledResult<void>[] = await Promise.allSettled(
      root ? [root.forget()] : []
    );
    if (!options.fs)
      cleanup.push(...(await Promise.allSettled([Promise.resolve().then(() => fs.destroy())])));
    const error = cleanup.find((result) => result.status === "rejected");
    // eslint-disable-next-line no-unsafe-finally -- Only successful operations can be replaced by a cleanup failure.
    if (!failed && error?.status === "rejected") throw error.reason;
  }
}

export function slugifyPlanPath(planPath: string): string {
  const base = path.basename(planPath);
  const normalized = path.normalize(path.isAbsolute(planPath) ? planPath : path.resolve(planPath));
  const digest = createHash("sha256").update(normalized).digest("hex").slice(0, 12);
  return native.harnessPlanSlug(base, digest);
}

export function makeRunLogFileName(role: string, date: Date = new Date()): string {
  const parts = [
    `${date.getUTCFullYear()}`,
    `${date.getUTCMonth() + 1}`,
    `${date.getUTCDate()}`,
    `${date.getUTCHours()}`,
    `${date.getUTCMinutes()}`,
    `${date.getUTCSeconds()}`,
    `${date.getUTCMilliseconds()}`
  ];
  return native.harnessLogFilename(role, parts);
}
