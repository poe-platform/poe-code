import { access, lstat, mkdir, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";
import type { HandlerEnv, HandlerFs } from "../index.js";

export const RESERVED_SERVICE_NAMES = new Set([
  "params",
  "secrets",
  "fetch",
  "fs",
  "env",
  "diagnostics",
  "progress",
  "runtimeOptions",
  "root",
  "signal",
  "stdin",
  "stdout",
  "stderr",
  "cwd",
  "regex",
  "registerCleanup",
  "invoke",
  "inputBudget"
]);

const RESERVED_SERVICE_NAMES_MESSAGE =
  `Available reserved names: ${[...RESERVED_SERVICE_NAMES].join(", ")}.`;

export function createFs(fs?: HandlerFs): HandlerFs {
  if (fs !== undefined) {
    return fs;
  }

  const adapter: HandlerFs = {
    async finalize(operation) { return operation(adapter); },
    readFile: async (path: string, encoding = "utf8") => readFile(path, { encoding }),
    readBytes: (path) => readFile(path),
    mkdir: async (path, options) => { await mkdir(path, options); },
    rm,
    writeFile: async (
      path: string,
      contents: string | Uint8Array,
      options?: { encoding?: BufferEncoding; flag?: string; mode?: number }
    ) => {
      await writeFile(path, contents, options);
    },
    exists: async (path: string) => {
      try {
        await access(path);
        return true;
      } catch {
        return false;
      }
    },
    lstat: async (path: string) => lstat(path),
    rename: async (fromPath: string, toPath: string) => rename(fromPath, toPath),
    unlink: async (path: string) => unlink(path)
  };
  return adapter;
}

export function createEnv(values: Record<string, string | undefined> = process.env): HandlerEnv {
  return {
    get(key: string): string | undefined {
      return values[key];
    }
  };
}

export function validateServices(services: object): void {
  for (const name of Object.keys(services)) {
    if (RESERVED_SERVICE_NAMES.has(name)) {
      throw new Error(
        `Service name "${name}" is reserved. Choose a different name. ${RESERVED_SERVICE_NAMES_MESSAGE}`
      );
    }
  }
}
