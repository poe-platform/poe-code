import type { FuseFileSystem, ResolvedFusePath } from "@poe-platform/safe-fs/contracts";
import { mkdirFusePath, resolveFusePath, rootFuseFileSystem } from "@poe-platform/safe-fs/runtime-core";
import { path } from "./portable-path.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { openDefaultFileSystem } from "#harness-tools-filesystem";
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
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const label = slugifyLabel(stem) || "plan";
  const pathDigest = bytesToHex(
    sha256(new TextEncoder().encode(normalizePlanPathForSlug(planPath)))
  ).slice(0, 12);
  return `${label}-${pathDigest}`;
}

export function makeRunLogFileName(role: string, date: Date = new Date()): string {
  const day = `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1, 2)}${pad(date.getUTCDate(), 2)}`;
  const time = `${pad(date.getUTCHours(), 2)}${pad(date.getUTCMinutes(), 2)}${pad(date.getUTCSeconds(), 2)}`;
  const ms = pad(date.getUTCMilliseconds(), 3);
  const safeRole = slugifyLabel(role) || "role";
  return `${day}-${time}-${ms}-${safeRole}.jsonl`;
}

function slugifyLabel(value: string): string {
  let out = "";
  for (const char of value) {
    const code = char.charCodeAt(0);
    const lower = code >= 97 && code <= 122;
    const upper = code >= 65 && code <= 90;
    const digit = code >= 48 && code <= 57;

    if (lower || digit) {
      out += char;
    } else if (upper) {
      out += String.fromCharCode(code + 32);
    } else if (char === "-" || char === "_") {
      out += char;
    } else {
      out += "-";
    }
  }

  return collapseDashes(out).replace(/^-+|-+$/g, "");
}

function normalizePlanPathForSlug(planPath: string): string {
  const resolvedPath = path.isAbsolute(planPath) ? planPath : path.resolve(planPath);
  return path.normalize(resolvedPath);
}

function collapseDashes(value: string): string {
  let out = "";
  let prevDash = false;
  for (const char of value) {
    if (char === "-") {
      if (!prevDash) {
        out += "-";
      }
      prevDash = true;
    } else {
      out += char;
      prevDash = false;
    }
  }
  return out;
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, "0");
}
