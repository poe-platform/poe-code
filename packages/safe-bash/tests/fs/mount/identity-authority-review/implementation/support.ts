import { readFuseFile, writeFuseFile, type FuseFileSystem, type FuseStat } from "@poe-code/safe-fs/runtime-core";
import { createCpCommand } from "../../../../../src/commands/cp/index.js";
import { toByteSource } from "../../../../../src/contracts/io.js";
import { createMemoryFuseFileSystem } from "../../../../../src/fs/memory/index.js";
export { compareEntries as comparison } from "../../../public-comparison.js";

export const bytes = (value: string): Uint8Array => new TextEncoder().encode(value);
export const text = async (filesystem: FuseFileSystem, path: string): Promise<string> => new TextDecoder().decode(await readFuseFile(filesystem, path));

export function wrapped(filesystem: FuseFileSystem, overrides: Partial<FuseFileSystem>): FuseFileSystem {
  return new Proxy(filesystem, {
    get(target, property) {
      if (Object.hasOwn(overrides, property)) return Reflect.get(overrides, property);
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

export function opaque(filesystem: FuseFileSystem, overrides: Partial<FuseFileSystem> = {}): FuseFileSystem {
  function strip(stat: FuseStat): FuseStat {
    const { identityDomain: ignoredDomain, dev: ignoredDev, ino: ignoredIno, ...remaining } = stat;
    return remaining;
  }
  return wrapped(filesystem, {
    lookup: async (...args) => {
      const entry = await filesystem.lookup(...args);
      return { ...entry, attr: strip(entry.attr) };
    },
    getattr: async (...args) => strip(await filesystem.getattr(...args)),
    ...overrides,
  });
}

export async function runCopy(fs: FuseFileSystem, source: string, target: string, signal = new AbortController().signal) {
  const errors: Uint8Array[] = [];
  const result = await createCpCommand().execute({
    fs, command: "cp", args: ["--", source, target], cwd: "/", env: {}, signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write(chunk) { errors.push(chunk.slice()); } },
  });
  return { ...result, stderr: Buffer.concat(errors).toString() };
}

export async function seeded(): Promise<FuseFileSystem> {
  const filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/source", bytes("source sentinel"));
  await writeFuseFile(filesystem, "/target", bytes("target sentinel"));
  return filesystem;
}
