import type { FuseFileSystem, FuseStat } from "@poe-code/safe-fs/runtime-core";
import { createCpCommand } from "../../src/commands/cp/index.js";
import { toByteSource } from "../../src/contracts/io.js";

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
